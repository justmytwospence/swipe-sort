export type SampleId = "frankenstein" | "dracula" | "invisible";

/** Original flat compositions for the public-domain books in the sign-in sample. No remote assets. */
export function SampleArt({ id }: { id: SampleId }) {
  return (
    <svg className="sample-art" viewBox="0 0 300 450" preserveAspectRatio="xMidYMid slice" aria-hidden focusable="false">
      {id === "frankenstein" ? <Frankenstein /> : id === "dracula" ? <Dracula /> : <Invisible />}
    </svg>
  );
}

const PROFILE = "M0 64 H104 L112 148 L140 188 L116 200 L122 232 L110 246 L118 266 L100 292 L106 386 H0 Z";

function Frankenstein() {
  return (
    <>
      <rect width="300" height="450" fill="#b5ee3a" />
      <path d={PROFILE} fill="#111111" />
      <path d={PROFILE} fill="#111111" transform="translate(300 0) scale(-1 1)" />
      <path d="M162 26 L124 214 L158 220 L132 424 L180 190 L146 184 L178 26 Z" fill="#ffffff" />
    </>
  );
}

function Dracula() {
  return (
    <>
      <rect width="300" height="450" fill="#ff4a1c" />
      <path d="M92 176 H138 L115 424 Z" fill="#f6f1e3" />
      <path d="M162 176 H208 L185 424 Z" fill="#f6f1e3" />
      <circle cx="150" cy="150" r="104" fill="none" stroke="#f6f1e3" strokeWidth="4" />
      <circle cx="150" cy="150" r="94" fill="#111111" />
    </>
  );
}

function Invisible() {
  const bands = [30, 94, 158, 222, 286, 350, 414];
  return (
    <>
      <rect width="300" height="450" fill="#2448e0" />
      {bands.map((y, i) => (
        <rect key={y} x={i % 2 ? 46 : 0} y={y} width="254" height="30" fill="#ffffff" />
      ))}
      <rect x="132" y="196" width="36" height="12" fill="#111111" />
      <circle cx="100" cy="202" r="40" fill="#111111" />
      <circle cx="200" cy="202" r="40" fill="#111111" />
    </>
  );
}
