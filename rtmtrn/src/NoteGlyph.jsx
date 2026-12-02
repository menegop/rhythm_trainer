import { memo } from "react";
import { getNote, isRestId } from "./rhythm.js";

// Draw the notation instead of relying on platform-specific music fonts.
// A viewBox fitted to the symbol allows even the shortest cell to remain legible.
function NoteHead({ x = 9, y = 43, open = false, whole = false }) {
  return <ellipse cx={x} cy={y} rx={whole ? 8 : 6.2} ry={4.5}
    transform={`rotate(${whole ? 0 : -20} ${x} ${y})`}
    fill={open ? "none" : "currentColor"} stroke="currentColor" strokeWidth={open ? 2.5 : 1} />;
}
function SingleNote({ x = 0, base, flags = 0, beamed = false }) {
  const whole = base === "whole";
  return <g transform={`translate(${x} 0)`}>
    <NoteHead x={10} open={whole || base === "half"} whole={whole} />
    {!whole && <path d="M15 42 V13" fill="none" stroke="currentColor" strokeWidth="2.2" />}
    {!beamed && Array.from({ length: flags }, (_, i) => <path key={i}
      d={`M15 ${13 + i * 6} C16 ${19 + i * 6}, 26 ${18 + i * 6}, 22 ${29 + i * 6}`}
      stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" fill="none" />)}
  </g>;
}
function Rest({ base, flags }) {
  if (base === "whole" || base === "half") return <g fill="currentColor">
    <path d="M2 28 H28" stroke="currentColor" strokeWidth="1.5" />
    <rect x="6" y={base === "whole" ? 28 : 21} width="18" height="7" />
  </g>;
  if (base === "quarter") return <path d="M11 8 L20 19 L12 28 L20 37 Q8 33 12 44 Q13 47 17 49 L10 46 Q5 42 9 35 L6 30 L14 20 Z" fill="currentColor" />;
  return <g stroke="currentColor" fill="currentColor">
    <path d="M22 10 L9 50" strokeWidth="2" strokeLinecap="round" />
    {Array.from({ length: flags }, (_, i) => <g key={i} transform={`translate(${-i * 3} ${i * 9})`}>
      <circle cx="11" cy="13" r="3.5" /><path d="M11 15 Q17 22 22 10" fill="none" strokeWidth="1.8" />
    </g>)}
  </g>;
}
export default memo(function NoteGlyph({ id, staff = false }) {
  const def = getNote(id);
  if (!def) return null;
  const { base, flags, dots = 0, count, tuplet, tie } = def;
  const rest = isRestId(id);
  if (staff && count === 3) {
    // Each of the three strikes occupies exactly one third of the cell.
    return <span className="staffTriplet" aria-hidden="true">
      {[0, 1, 2].map(i => <svg key={i} className="musicGlyph" viewBox="0 0 30 54" width="30" height="54" aria-hidden="true" focusable="false">
        <SingleNote base={base} flags={flags} />
      </svg>)}
      <span className="tripletBracket"><span>3</span></span>
    </span>;
  }
  const width = count === 3 ? 78 : tie ? 62 : 30 + dots * 7;
  return <svg className="musicGlyph" viewBox={`0 0 ${width} 54`} width={width} height="54" aria-hidden="true" focusable="false" draggable="false">
    {count === 3 ? <>
      {[0, 24, 48].map((x) => <SingleNote key={x} x={x} base={base} flags={flags} beamed={flags > 0} />)}
      {Array.from({ length: flags }, (_, i) => <path key={i} d={`M15 ${13 + 5 * i} H63`} stroke="currentColor" strokeWidth="3.5" />)}
      <path d="M9 10 V5 H29 M49 5 H64 V10" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <text x="39" y="9" textAnchor="middle" fill="currentColor" fontSize="12" fontWeight="700">3</text>
    </> : tie ? <>
      <SingleNote base="half" /><SingleNote x={31} base="eighth" flags={1} />
      <path d="M12 48 Q25 55 42 48" stroke="currentColor" strokeWidth="1.7" fill="none" />
    </> : <>
      {rest ? <Rest base={base} flags={flags} /> : <SingleNote base={base} flags={flags} />}
      {Array.from({ length: dots }, (_, i) => <circle key={i} cx={29 + i * 7} cy={rest ? 29 : 41} r="2.3" fill="currentColor" />)}
      {tuplet && <text x="5" y="11" textAnchor="middle" fill="currentColor" fontSize="11" fontWeight="700">3</text>}
    </>}
  </svg>;
});
