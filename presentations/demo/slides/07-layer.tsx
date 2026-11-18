import { BulletsSlide } from "@liebstoeckel/components";
import spark from "../assets/spark.svg";

// A layout slide with a free layer: a box, a text in it, an arrow and a picture,
// placed in canvas pixels (1280x720) in front of the layout's own content.
export default function Layered() {
  return (
    <BulletsSlide
      kicker="Free layer"
      title="Placed by hand, over any layout"
      bullets={["A text box, a picture and shapes", "In canvas pixels, in front of the slide", "One line per item in the source"]}
      layer={[
        { id: "box", kind: "shape", shape: "rect", x: 880, y: 430, w: 320, h: 104, radius: "soft", weight: "thin" },
        { id: "note", kind: "text", x: 904, y: 452, w: 272, text: "**One list** in the source,\nin front of the layout", tone: "accent" },
        { id: "arrow", kind: "shape", shape: "arrow", x: 870, y: 470, w: -110, h: -70 },
        { id: "spark", kind: "image", src: spark, alt: "", x: 1104, y: 72, w: 96, fit: "contain" },
      ]}
    />
  );
}
