import json
import logging
import os
from collections.abc import Mapping

from google import genai
from google.genai import types
from groq import APITimeoutError as GroqTimeout
from groq import Groq
from httpx2 import TimeoutException as GeminiTimeout
from openai import APITimeoutError as OpenAITimeout
from openai import OpenAI
from server.workspace import WORKSPACE_SCHEMA, Workspace, parse_workspace


logger = logging.getLogger(__name__)
TIMEOUT_SECONDS = 75
MAX_OUTPUT_TOKENS = 8192


class DashboardGenerationError(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code


def _invalid_output() -> DashboardGenerationError:
    return DashboardGenerationError(
        502, "The provider returned an incomplete or invalid workspace. Try a simpler request."
    )


def _generate_gemini(prompt: str, model: str, api_key: str) -> str:
    with genai.Client(
        api_key=api_key,
        vertexai=False,
        http_options=types.HttpOptions(
            timeout=TIMEOUT_SECONDS * 1000,
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    ) as client:
        result = client.models.generate_content(
            model=model,
            contents=prompt,
            config=types.GenerateContentConfig(
                max_output_tokens=MAX_OUTPUT_TOKENS,
                automatic_continuation=False,
                response_mime_type="application/json",
                response_json_schema=WORKSPACE_SCHEMA,
            ),
        )
        if not result.candidates or result.candidates[0].finish_reason != types.FinishReason.STOP:
            raise _invalid_output()
        return result.text or ""


def _generate_openai(prompt: str, model: str, api_key: str) -> str:
    prompt, response_format = _json_request(prompt, model.startswith(("gpt-5", "gpt-4o", "gpt-4.1")))
    with OpenAI(api_key=api_key, timeout=TIMEOUT_SECONDS, max_retries=0) as client:
        result = client.chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": prompt}],
            max_completion_tokens=MAX_OUTPUT_TOKENS,
            response_format=response_format,
        )
        if not result.choices or result.choices[0].finish_reason != "stop":
            raise _invalid_output()
        return result.choices[0].message.content or ""


def _generate_groq(prompt: str, model: str, api_key: str) -> str:
    prompt, response_format = _json_request(prompt, model in {"openai/gpt-oss-120b", "openai/gpt-oss-20b"})
    with Groq(api_key=api_key, timeout=TIMEOUT_SECONDS, max_retries=0) as client:
        result = client.chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": prompt}],
            max_completion_tokens=MAX_OUTPUT_TOKENS,
            response_format=response_format,
        )
        if not result.choices or result.choices[0].finish_reason != "stop":
            raise _invalid_output()
        return result.choices[0].message.content or ""


PROVIDERS = {
    "gemini": (_generate_gemini, "gemini-4-hydrogen", "GEMINI_API_KEY"),
    "openai": (_generate_openai, "gpt-5", "OPENAI_API_KEY"),
    "groq": (_generate_groq, "openai/gpt-oss-120b", "GROQ_API_KEY"),
}


def _json_request(prompt: str, native_schema: bool) -> tuple[str, dict]:
    if native_schema:
        return prompt, {
            "type": "json_schema",
            "json_schema": {"name": "workspace_v1", "strict": True, "schema": WORKSPACE_SCHEMA},
        }
    return prompt + "\nOUTPUT JSON SCHEMA:\n" + json.dumps(WORKSPACE_SCHEMA), {"type": "json_object"}


def generate_workspace(prompt: str, allowed_sources: Mapping[str, tuple[str, str]]) -> Workspace:
    provider = os.getenv("DASHBOARD_PROVIDER", "").strip().lower() or "gemini"
    if provider not in PROVIDERS:
        raise DashboardGenerationError(
            503, "Set DASHBOARD_PROVIDER to gemini, openai, or groq in server/.env."
        )

    generate, default_model, key_name = PROVIDERS[provider]
    model = os.getenv("DASHBOARD_MODEL", "").strip() or default_model
    api_key = os.getenv(key_name, "").strip()
    if not api_key:
        raise DashboardGenerationError(503, f"Set {key_name} in server/.env to generate dashboards.")

    try:
        output = generate(prompt, model, api_key)
    except DashboardGenerationError:
        raise
    except (TimeoutError, GeminiTimeout, GroqTimeout, OpenAITimeout):
        raise DashboardGenerationError(504, "Dashboard generation timed out. Please try again.") from None
    except Exception as error:
        status = getattr(error, "status_code", None) or getattr(error, "code", None)
        logger.warning(
            "Dashboard provider %s failed (%s, HTTP status %s)",
            provider,
            type(error).__name__,
            status if isinstance(status, int) else "unknown",
        )
        if status == 429:
            raise DashboardGenerationError(
                429, "Dashboard generation reached the provider's rate or quota limit. Try again later."
            ) from None
        if status in (408, 504):
            raise DashboardGenerationError(504, "Dashboard generation timed out. Please try again.") from None
        if status in (401, 403, 404):
            raise DashboardGenerationError(
                502, "The dashboard provider rejected the request. Check the API key and dashboard model access."
            ) from None
        raise DashboardGenerationError(502, "The dashboard provider failed. Please try again.") from None

    try:
        return parse_workspace(output, allowed_sources)
    except (ValueError, RecursionError):
        raise _invalid_output() from None
