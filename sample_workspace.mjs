export default {
  "schema_version": 1,
  "title": "Studio launch brief",
  "description": "A fictional creative team is preparing a design-system launch. Use this workspace to review progress, compare directions, and work through the launch checklist.",
  "source_ids": [
    "source-1"
  ],
  "components": [
    {
      "id": "approval-progress",
      "type": "metric",
      "span": "half",
      "source_ids": [],
      "props": {
        "label": "Assets ready for launch",
        "value": "18 / 24",
        "detail": "Six assets are still in review or awaiting a first draft."
      }
    },
    {
      "id": "asset-status",
      "type": "pie_chart",
      "span": "half",
      "source_ids": [],
      "props": {
        "title": "Asset status",
        "points": [
          {
            "label": "Ready",
            "value": 18
          },
          {
            "label": "In review",
            "value": 4
          },
          {
            "label": "To draft",
            "value": 2
          }
        ]
      }
    },
    {
      "id": "approval-trend",
      "type": "line_chart",
      "span": "half",
      "source_ids": [],
      "props": {
        "title": "Approvals by week",
        "points": [
          {
            "label": "Week 1",
            "value": 3
          },
          {
            "label": "Week 2",
            "value": 7
          },
          {
            "label": "Week 3",
            "value": 12
          },
          {
            "label": "Week 4",
            "value": 18
          }
        ]
      }
    },
    {
      "id": "review-queue",
      "type": "bar_chart",
      "span": "half",
      "source_ids": [],
      "props": {
        "title": "Outstanding work",
        "points": [
          {
            "label": "Motion",
            "value": 2
          },
          {
            "label": "Docs",
            "value": 3
          },
          {
            "label": "Social",
            "value": 1
          }
        ]
      }
    },
    {
      "id": "deliverables",
      "type": "table",
      "span": "full",
      "source_ids": [],
      "props": {
        "title": "Deliverables",
        "columns": [
          "Asset",
          "Owner",
          "Status",
          "Priority"
        ],
        "rows": [
          [
            "Launch guide",
            "Maya",
            "In review",
            "1"
          ],
          [
            "Motion toolkit",
            "Lee",
            "To draft",
            "2"
          ],
          [
            "Component kit",
            "Jordan",
            "Ready",
            "1"
          ],
          [
            "Social templates",
            "Casey",
            "In review",
            "3"
          ]
        ],
        "interactions": [
          "filter",
          "sort"
        ]
      }
    },
    {
      "id": "directions",
      "type": "comparison_table",
      "span": "full",
      "source_ids": [],
      "props": {
        "title": "Creative direction comparison",
        "columns": [
          "Dimension",
          "Editorial",
          "Modular"
        ],
        "rows": [
          [
            "Strength",
            "Clear narrative",
            "Easier reuse across channels"
          ],
          [
            "Best fit",
            "Launch story and keynote",
            "Templates and documentation"
          ]
        ],
        "interactions": []
      }
    },
    {
      "id": "launch-checklist",
      "type": "checklist",
      "span": "half",
      "source_ids": [],
      "props": {
        "title": "Launch checklist",
        "interaction": "toggle",
        "items": [
          {
            "id": "component-audit",
            "label": "Audit the component kit",
            "checked": true
          },
          {
            "id": "motion-review",
            "label": "Review reduced-motion variants",
            "checked": false
          },
          {
            "id": "handoff",
            "label": "Share the launch guide with partners",
            "checked": false
          }
        ]
      }
    },
    {
      "id": "milestones",
      "type": "timeline",
      "span": "half",
      "source_ids": [],
      "props": {
        "title": "Launch milestones",
        "items": [
          {
            "date_label": "Monday",
            "title": "Asset review",
            "text": "Agree on the last edits with motion and documentation."
          },
          {
            "date_label": "Thursday",
            "title": "Internal preview",
            "text": "Walk the team through the component kit and launch story."
          }
        ]
      }
    },
    {
      "id": "review-decisions",
      "type": "accordion",
      "span": "full",
      "source_ids": [],
      "props": {
        "title": "Review decisions",
        "interaction": "expand",
        "items": [
          {
            "title": "Where do the numbers come from?",
            "text": "The names, counts, and deliverables are fictional. This sample always opens with the same data."
          }
        ]
      }
    },
    {
      "id": "sample-reference",
      "type": "sources",
      "span": "full",
      "source_ids": [
        "source-1"
      ],
      "props": {
        "title": "Reference example"
      }
    }
  ],
  "references": [
    {
      "id": "source-1",
      "title": "Example Domain (demonstration link)",
      "url": "https://example.com/"
    }
  ]
};
