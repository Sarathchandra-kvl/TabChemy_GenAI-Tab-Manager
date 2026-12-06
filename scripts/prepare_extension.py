from pathlib import Path
from shutil import copyfile


ROOT = Path(__file__).resolve().parents[1]
FILES = {
    "manifest.json", "background.js", "popup.html", "popup.css", "popup.js",
    "browser_context.mjs", "content_extractor.js", "chat_format.mjs",
    "workspace.html", "workspace.css", "workspace.mjs", "workspace_renderer.mjs", "workspace_storage.mjs",
    "theme.css", "sample_workspace.mjs",
    "icons/icon16.png", "icons/icon48.png", "icons/icon128.png", "icons/tabchemy.svg",
}


def main() -> None:
    output = ROOT / ".extension-dev"
    output.mkdir(exist_ok=True)
    if output.is_symlink() or output.is_junction():
        raise SystemExit("The extension output must be a normal directory.")
    for item in output.iterdir():
        if item.name == "icons" and item.is_dir() and not (item.is_symlink() or item.is_junction()):
            entries = item.iterdir()
        else:
            entries = (item,)
        if any(entry.relative_to(output).as_posix() not in FILES or not entry.is_file() or entry.is_symlink()
               for entry in entries):
            raise SystemExit("Unexpected items in .extension-dev. Use a directory containing only the extension files.")
    for filename in FILES:
        target = output / filename
        target.parent.mkdir(exist_ok=True)
        copyfile(ROOT / filename, target)
    print(output)


if __name__ == "__main__":
    main()
