// Generated from the layouts' own types and the tags in their doc comments by
// layout-schema-gen.ts. Do not edit; run: bun run packages/components/src/layout-schema-gen.ts

import type { LayoutSchema } from "./markup";

/** Each layout of this package as an editor reads it: its props with their kinds, the
 *  part each renders as, its lists with their bounds and what a new item starts as,
 *  and the role of each prop. */
export const LAYOUT_SCHEMA: Readonly<Record<string, LayoutSchema>> = {
  "BigStatSlide": {
    "name": "Big figures",
    "summary": "One to four key figures that count up as the slide shows.",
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
        "role": "title",
        "placeholder": "Title"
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
        "role": "items",
        "placeholder": [
          {
            "value": 100,
            "label": "What the figure counts"
          }
        ]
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
    "name": "Bullets",
    "summary": "A heading and a list of points.",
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
        "role": "title",
        "placeholder": "Title"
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
        "role": "items",
        "placeholder": [
          "First point",
          "Second point",
          "Third point"
        ]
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
    "name": "Chart",
    "summary": "One chart with a heading and the sentence it proves.",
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
        "role": "title",
        "placeholder": "Title"
      },
      "insight": {
        "kind": "text",
        "required": false,
        "part": "insight",
        "role": "lede",
        "placeholder": "The one thing the chart shows"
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
    "name": "Closing",
    "summary": "The last slide: a thank you or what to do next.",
    "props": {
      "title": {
        "kind": "text",
        "required": true,
        "part": "title",
        "role": "title",
        "placeholder": "Thank you"
      },
      "subtitle": {
        "kind": "text",
        "required": false,
        "part": "subtitle",
        "role": "lede",
        "placeholder": "Questions, and where to find us"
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
    "name": "Picture",
    "summary": "One picture as the slide, with a heading and a caption.",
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
        "role": "title",
        "placeholder": "Title"
      },
      "caption": {
        "kind": "text",
        "required": false,
        "part": "caption",
        "role": "lede",
        "placeholder": "A caption for the picture"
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
    "name": "Quote",
    "summary": "One quote in large type, with who said it.",
    "props": {
      "quote": {
        "kind": "text",
        "required": true,
        "part": "quote",
        "role": "title",
        "placeholder": "The words you quote"
      },
      "attribution": {
        "kind": "text",
        "required": false,
        "part": "attribution",
        "placeholder": "Who said it"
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
    "name": "Section",
    "summary": "Opens a new part of the talk with a large title.",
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
        "role": "title",
        "placeholder": "Section title"
      },
      "subtitle": {
        "kind": "text",
        "required": false,
        "part": "subtitle",
        "role": "lede",
        "placeholder": "What this part covers"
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
    "name": "Title",
    "summary": "The opening slide: the talk's title, a line under it, and room for a picture.",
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
        "role": "title",
        "placeholder": "Title of your talk"
      },
      "subtitle": {
        "kind": "text",
        "required": false,
        "part": "subtitle",
        "role": "lede",
        "placeholder": "What it is about, in one line"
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
    "name": "Two columns",
    "summary": "Two sides next to each other: before and after, problem and approach.",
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
        "role": "title",
        "placeholder": "Title"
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
        "part": "left",
        "placeholder": {
          "heading": "One side",
          "bullets": [
            "A point",
            "Another point"
          ]
        }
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
        "part": "right",
        "placeholder": {
          "heading": "The other side",
          "bullets": [
            "A point",
            "Another point"
          ]
        }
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
