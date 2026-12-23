import {Circle, Layout, Line, makeScene2D, Path} from '@motion-canvas/2d';
import {createSignal, linear, useScene, Vector2} from '@motion-canvas/core';

// The eye on the control page. No background, so it suits light and dark.
// Everything repeats a whole number of times in LENGTH, so the loop has no seam.
const LENGTH = 16;
const VIOLET = '#7c5cff';
const TAU = Math.PI * 2;

const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

// Where the eye looks, and when: [second, x, y]
const LOOKS: [number, number, number][] = [
  [0, 0, 0], [2.4, -46, 6], [5, 48, -10], [7.6, 30, 16], [10, -34, -12], [12.6, 0, 0],
];
const BLINKS = [1.9, 7.1, 7.5, 13.4];

const RINGS = [
  {size: 520, turns: 1, dots: [0, 0.42], r: 9},
  {size: 720, turns: -1, dots: [0.15, 0.5, 0.8], r: 7},
  {size: 940, turns: 1, dots: [0.3, 0.72], r: 6},
];

export default makeScene2D(function* (view) {
  const awake = useScene().variables.get('awake', 1); // 0 when the browser is off
  const t = createSignal(0);

  const look = () => {
    if (!awake()) return new Vector2(0, 0);
    let at = new Vector2(LOOKS[0][1], LOOKS[0][2]);
    for (const [when, x, y] of LOOKS) at = Vector2.lerp(at, new Vector2(x, y), smooth((t() - when) / 0.55));
    return at;
  };
  // 1 is wide open, 0 is shut.
  const open = () => {
    if (!awake()) return 0;
    let lid = 1;
    for (const when of BLINKS) lid = Math.min(lid, smooth(Math.abs(t() - when) / 0.17));
    return lid;
  };
  const lids = () => {
    const h = 150 * open();
    const sag = 34 * (1 - open()); // shut lids rest in a gentle curve
    return `M -230 0 C -130 ${-h + sag}, 130 ${-h + sag}, 230 0 C 130 ${h + sag}, -130 ${h + sag}, -230 0 Z`;
  };
  const breathe = () => Math.sin((t() / LENGTH) * TAU * 4);

  // Drawn for 1920 x 1080; eye.meta makes the picture smaller, near its size
  // on the page, so that thin lines stay smooth.
  view.add(
    <Layout scale={0.6}>
      {/* Soft waves going out */}
      {[0, 1, 2].map(i => {
        const p = () => ((t() / LENGTH) * 4 + i / 3) % 1;
        return (
          <Circle
            size={() => 420 + p() * 640}
            stroke={VIOLET}
            lineWidth={3}
            opacity={() => (awake() ? 0.22 : 0.08) * Math.sin(p() * Math.PI)}
          />
        );
      })}

      {/* Orbits */}
      {RINGS.map(ring => (
        <Layout rotation={() => (awake() ? (t() / LENGTH) * 360 * ring.turns : 0)}>
          <Circle size={ring.size} stroke={VIOLET} lineWidth={5} lineDash={[0, 18]} lineCap="round" opacity={0.3} />
          {ring.dots.map(d => (
            <Circle
              x={(Math.cos(d * TAU) * ring.size) / 2}
              y={(Math.sin(d * TAU) * ring.size) / 2}
              size={ring.r * 2}
              fill={VIOLET}
              opacity={() => (awake() ? 0.9 : 0.3)}
            />
          ))}
        </Layout>
      ))}

      <Layout scale={() => 1 + breathe() * 0.012}>
        <Circle size={330} fill={VIOLET} opacity={() => (awake() ? 0.1 + breathe() * 0.025 : 0.05)} />
        <Path data={lids} fill={VIOLET} opacity={0.12} />
        {/* The iris, cut off by the lids */}
        <Layout cache>
          <Path data={lids} fill="#fff" />
          <Layout position={look} compositeOperation="source-in" cache>
            <Circle size={132} fill={VIOLET} />
            <Circle size={62} fill="#1a1530" />
            <Circle x={20} y={-22} size={22} fill="#fff" />
          </Layout>
        </Layout>
        <Path data={lids} stroke={VIOLET} lineWidth={13} lineJoin="round" lineCap="round" />
        {/* Lashes, only while asleep */}
        {[-120, -42, 42, 120].map(x => (
          <Line
            points={[[x, 26 - Math.abs(x) * 0.09], [x * 1.12, 58 - Math.abs(x) * 0.12]]}
            stroke={VIOLET}
            lineWidth={11}
            lineCap="round"
            opacity={() => (awake() ? 0 : 1)}
          />
        ))}
      </Layout>
    </Layout>,
  );

  yield* t(LENGTH, LENGTH, linear);
});
