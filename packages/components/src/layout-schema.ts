// Generated from the layouts' own types and the tags in their doc comments by
// layout-schema-gen.ts. Do not edit; run: bun run packages/components/src/layout-schema-gen.ts

import type { LayoutSchema } from "./markup";

/** Each layout of this package as an editor reads it: its props with their kinds, the
 *  part each renders as, its lists with their bounds and what a new item starts as,
 *  and the role of each prop. */
export const LAYOUT_SCHEMA: Readonly<Record<string, LayoutSchema>> = {
  "BigStatSlide": {
    "props": {
      "kicker": {
        "kind": "text",
        "required": false,
        "part": "kicker",
        "role": "kicker"
      },
      "title": {
        "kind": "text",
        "required": false,
        "part": "title",
        "role": "title"
      },
      "stats": {
        "kind": "list",
        "item": {
          "kind": "object",
          "fields": {
            "value": {
              "kind": "number-or-text",
              "required": true,
              "role": "figure"
            },
            "label": {
              "kind": "text",
              "required": true,
              "part": "label"
            },
            "prefix": {
              "kind": "text",
              "required": false
            },
            "suffix": {
              "kind": "text",
              "required": false
            },
            "decimals": {
              "kind": "number",
              "required": false
            },
            "note": {
              "kind": "text",
              "required": false,
              "part": "note"
            }
          }
        },
        "part": "stat",
        "container": "stats",
        "min": 1,
        "max": 4,
        "newItem": {
          "value": 0,
          "label": "New figure"
        },
        "required": true,
        "role": "items"
      },
      "aside": {
        "kind": "slot",
        "required": false,
        "part": "aside"
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      }
    }
  },
  "BulletsSlide": {
    "props": {
      "kicker": {
        "kind": "text",
        "required": false,
        "part": "kicker",
        "role": "kicker"
      },
      "title": {
        "kind": "text",
        "required": true,
        "part": "title",
        "role": "title"
      },
      "bullets": {
        "kind": "list",
        "item": {
          "kind": "object",
          "fields": {
            "text": {
              "kind": "text",
              "required": true
            },
            "detail": {
              "kind": "text",
              "required": false,
              "part": "detail"
            }
          }
        },
        "part": "bullets",
        "container": "list",
        "min": 1,
        "max": 12,
        "newItem": "New point",
        "shorthand": "text",
        "required": true,
        "role": "items"
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      }
    }
  },
  "ChartSlide": {
    "props": {
      "kicker": {
        "kind": "text",
        "required": false,
        "part": "kicker",
        "role": "kicker"
      },
      "title": {
        "kind": "text",
        "required": true,
        "part": "title",
        "role": "title"
      },
      "insight": {
        "kind": "text",
        "required": false,
        "part": "insight",
        "role": "lede"
      },
      "aside": {
        "kind": "slot",
        "required": false,
        "part": "aside"
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      },
      "children": {
        "kind": "slot",
        "required": true,
        "part": "chart",
        "role": "figure"
      }
    }
  },
  "ClosingSlide": {
    "props": {
      "title": {
        "kind": "text",
        "required": true,
        "part": "title",
        "role": "title"
      },
      "subtitle": {
        "kind": "text",
        "required": false,
        "part": "subtitle",
        "role": "lede"
      },
      "contact": {
        "kind": "text",
        "required": false,
        "part": "contact"
      },
      "url": {
        "kind": "text",
        "required": false
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      }
    }
  },
  "ImageSlide": {
    "props": {
      "image": {
        "kind": "picture",
        "required": true,
        "part": "image",
        "role": "picture"
      },
      "kicker": {
        "kind": "text",
        "required": false,
        "part": "kicker",
        "role": "kicker"
      },
      "title": {
        "kind": "text",
        "required": false,
        "part": "title",
        "role": "title"
      },
      "caption": {
        "kind": "text",
        "required": false,
        "part": "caption"
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      }
    }
  },
  "QuoteSlide": {
    "props": {
      "quote": {
        "kind": "text",
        "required": true,
        "part": "quote",
        "role": "title"
      },
      "attribution": {
        "kind": "text",
        "required": false,
        "part": "attribution"
      },
      "role": {
        "kind": "text",
        "required": false
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      }
    }
  },
  "SectionSlide": {
    "props": {
      "index": {
        "kind": "number",
        "required": false,
        "part": "index"
      },
      "title": {
        "kind": "text",
        "required": true,
        "part": "title",
        "role": "title"
      },
      "subtitle": {
        "kind": "text",
        "required": false,
        "part": "subtitle",
        "role": "lede"
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      }
    }
  },
  "TitleSlide": {
    "props": {
      "kicker": {
        "kind": "text",
        "required": false,
        "part": "kicker",
        "role": "kicker"
      },
      "title": {
        "kind": "text",
        "required": true,
        "part": "title",
        "role": "title"
      },
      "subtitle": {
        "kind": "text",
        "required": false,
        "part": "subtitle",
        "role": "lede"
      },
      "byline": {
        "kind": "text",
        "required": false,
        "part": "byline"
      },
      "date": {
        "kind": "text",
        "required": false
      },
      "image": {
        "kind": "picture",
        "placements": [
          "beside",
          "background"
        ],
        "required": false,
        "part": "image",
        "role": "picture"
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      }
    }
  },
  "TwoColumnSlide": {
    "props": {
      "kicker": {
        "kind": "text",
        "required": false,
        "part": "kicker",
        "role": "kicker"
      },
      "title": {
        "kind": "text",
        "required": true,
        "part": "title",
        "role": "title"
      },
      "left": {
        "kind": "object",
        "fields": {
          "heading": {
            "kind": "text",
            "required": false
          },
          "text": {
            "kind": "text",
            "required": false
          },
          "bullets": {
            "kind": "list",
            "item": {
              "kind": "object",
              "fields": {
                "text": {
                  "kind": "text",
                  "required": true
                },
                "detail": {
                  "kind": "text",
                  "required": false,
                  "part": "detail"
                }
              }
            },
            "part": "bullets",
            "min": 0,
            "max": 8,
            "newItem": "New point",
            "shorthand": "text",
            "required": false,
            "role": "items"
          },
          "children": {
            "kind": "slot",
            "required": false
          }
        },
        "required": true,
        "part": "left"
      },
      "right": {
        "kind": "object",
        "fields": {
          "heading": {
            "kind": "text",
            "required": false
          },
          "text": {
            "kind": "text",
            "required": false
          },
          "bullets": {
            "kind": "list",
            "item": {
              "kind": "object",
              "fields": {
                "text": {
                  "kind": "text",
                  "required": true
                },
                "detail": {
                  "kind": "text",
                  "required": false,
                  "part": "detail"
                }
              }
            },
            "part": "bullets",
            "min": 0,
            "max": 8,
            "newItem": "New point",
            "shorthand": "text",
            "required": false,
            "role": "items"
          },
          "children": {
            "kind": "slot",
            "required": false
          }
        },
        "required": true,
        "part": "right"
      },
      "parts": {
        "kind": "parts",
        "required": false
      },
      "layer": {
        "kind": "layer",
        "required": false
      }
    }
  }
};
