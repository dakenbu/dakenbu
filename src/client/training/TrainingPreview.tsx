import { handBox, handFrame, tilePosition } from "./hand-frames";
import home from "./hands.webp";
import { KeyboardDiagram } from "./KeyboardDiagram";
import "./training.css";

function preview(tile: number, right: boolean) {
  const pos = tilePosition(tile);
  return {
    ...handBox(pos, right),
    backgroundImage: `url("${home}")`, backgroundSize: pos.backgroundSize, backgroundPosition: pos.backgroundPosition,
  };
}

export function TrainingPreview() {
  return (
    <div className="drill-preview mx-auto max-w-80" aria-hidden="true">
      <KeyboardDiagram active="fj" layout="jis">
        <span className="drill-hands" aria-hidden="true">
          <span className="drill-hand" data-side="left" style={preview(handFrame("f"), false)} />
          <span className="drill-hand" data-side="right" style={preview(handFrame("j"), true)} />
        </span>
      </KeyboardDiagram>
    </div>
  );
}
