import {Circle, Layout, Line, makeScene2D, Rect, Txt} from '@motion-canvas/2d';
import {
  all,
  createRef,
  createSignal,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  linear,
  loop,
  SimpleSignal,
  waitFor,
} from '@motion-canvas/core';

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const VIOLET = '#9b85ff';
const INK = '#efedf9';
const MUTED = '#9d9ab4';
const GREEN = '#50d68a';
const AMBER = '#ffb52e';
const RED = '#ff8088';
const BLOCKS = 10;

const STEPS = [
  'Open the orders page',
  'Read the page',
  'Open the reports page',
  'Take a screenshot',
];

// The same colours as the real panel: green, amber from 50%, red above 80%.
const tone = (pct: number) => (pct > 80 ? RED : pct >= 50 ? AMBER : GREEN);

export default makeScene2D(function* (view) {
  const stage = createRef<Rect>();
  const panel = createRef<Rect>();
  const status = createRef<Txt>();
  const step = createRef<Txt>();
  const caption = createRef<Txt>();
  const chip = createRef<Rect>();
  const bubble = createRef<Rect>();
  const bug = createRef<Rect>();
  const upload = createRef<Rect>();
  const uploadText = createRef<Txt>();
  const pointer = createRef<Line>();

  const clock = createSignal(0);
  const live = createSignal(0); // 1 while Claude works
  const ctx = createSignal(0);
  const week = createSignal(0);
  const five = createSignal(0);
  const rows = STEPS.map(() => ({
    row: createRef<Layout>(),
    spin: createRef<Circle>(),
    tick: createRef<Layout>(),
  }));

  const meter = (name: string, x: number, pct: SimpleSignal<number>) => (
    <Layout x={x}>
      <Txt offset={[-1, 0]} fontFamily={MONO} fontSize={32} fill="#a5adff" text={name} />
      {Array.from({length: BLOCKS}, (_, i) => (
        <Rect x={name.length * 20 + 14 + i * 23} offset={[-1, 0]} width={18} height={32} fill="#2b2940">
          <Rect
            x={-9}
            offset={[-1, 0]}
            height={32}
            width={() => 18 * Math.min(1, Math.max(0, (pct() / 100) * BLOCKS - i))}
            fill={() => tone(pct())}
            opacity={() => {
              // A light runs along the bar while Claude works.
              const sweep = ((clock() / 1.4) % 1) * (BLOCKS + 6) - 3;
              const glow = Math.max(0, 1 - Math.abs(i - sweep) / 2.5);
              return 1 - live() * 0.35 * (1 - glow);
            }}
          />
        </Rect>
      ))}
      <Txt
        x={name.length * 20 + 329}
        offset={[1, 0]}
        fontFamily={MONO}
        fontSize={32}
        fontWeight={700}
        fill={() => tone(pct())}
        text={() => `${Math.round(pct())}%`}
      />
    </Layout>
  );

  view.add(
    <Rect ref={stage} width={1920} height={1080} fill="#0e0d17">
      <Rect
        ref={panel}
        y={-75}
        width={1640}
        height={810}
        radius={36}
        fill="#191726"
        stroke={() => (live() > 0.5 ? VIOLET : '#2c2a40')}
        lineWidth={4}
        shadowColor={() => (live() > 0.5 ? '#9b85ff66' : '#00000088')}
        shadowBlur={70}
        opacity={0}
      >
        <Txt
          x={-770}
          y={-345}
          offset={[-1, 0]}
          fontFamily={FONT}
          fontSize={32}
          fontWeight={700}
          letterSpacing={3}
          fill={MUTED}
          text="ASK CLAUDE"
        />
        <Txt
          ref={status}
          x={-525}
          y={-345}
          offset={[-1, 0]}
          fontFamily={FONT}
          fontSize={34}
          fontWeight={650}
          fill="#4fd6a0"
          text="Connected"
        />

        {/* Live meters */}
        <Rect y={-245} width={1550} height={96} radius={24} fill="#100f1a" stroke="#2c2a40" lineWidth={3}>
          {Array.from({length: 5}, (_, i) => (
            <Rect
              x={-735 + i * 13}
              width={7}
              radius={3}
              fill={() => (live() > 0.5 ? '#b9a8ff' : '#6d6a88')}
              height={() =>
                8 + live() * (14 + 13 * Math.sin(clock() * 6 + i * 1.1) * Math.cos(clock() * 2.4 + i))
              }
            />
          ))}
          <Txt x={-655} offset={[-1, 0]} fontFamily={MONO} fontSize={32} fontWeight={700} fill={INK} text="Claude" />
          {meter('ctx', -500, ctx)}
          {meter('wk', -75, week)}
          {meter('5h', 330, five)}
        </Rect>

        {/* What was asked */}
        <Rect ref={bubble} x={475} y={-130} width={600} height={78} radius={26} fill="#2a2350" opacity={0}>
          <Txt fontFamily={FONT} fontSize={34} fill={INK} text="Find broken pages on this site" />
        </Rect>

        {/* What Claude does */}
        {STEPS.map((text, i) => (
          <Layout ref={rows[i].row} x={-735} y={-60 + i * 84} opacity={0}>
            {i > 0 && <Rect y={-42} width={4} height={36} fill="#3d3a56" />}
            <Circle ref={rows[i].spin} size={42} stroke={VIOLET} lineWidth={5} startAngle={0} endAngle={110} rotation={() => clock() * 420} />
            <Layout ref={rows[i].tick} scale={0}>
              <Circle size={46} fill="#123a2c" />
              <Line points={[[-10, 1], [-3, 8], [10, -8]]} stroke="#4fd6a0" lineWidth={5} lineCap="round" lineJoin="round" />
            </Layout>
            <Txt x={46} offset={[-1, 0]} fontFamily={FONT} fontSize={36} fill={INK} text={text} />
          </Layout>
        ))}

        {/* The bug it found */}
        <Rect ref={bug} x={365} y={85} width={820} height={300} radius={28} fill="#211f31" stroke="#3d3a56" lineWidth={3} opacity={0}>
          <Txt x={-370} y={-100} offset={[-1, 0]} fontFamily={FONT} fontSize={28} fontWeight={700} letterSpacing={3} fill={MUTED} text="BUGS FOUND" />
          <Rect x={-275} y={30} width={190} height={130} radius={14} fill="#f5f4fa">
            <Rect y={-52} width={190} height={26} radius={[14, 14, 0, 0]} fill="#cfccdd" />
            <Txt y={14} fontFamily={FONT} fontSize={44} fontWeight={800} fill="#c2313a" text="500" />
          </Rect>
          <Txt x={-150} y={-10} offset={[-1, 0]} fontFamily={FONT} fontSize={36} fontWeight={700} fill={INK} text="Reports page does not open" />
          <Rect ref={upload} x={-40} y={65} width={220} height={70} radius={20} fill={VIOLET}>
            <Txt ref={uploadText} fontFamily={FONT} fontSize={32} fontWeight={700} fill="#14102b" text="Upload" />
          </Rect>
        </Rect>

        {/* Saved prompts */}
        <Txt x={-770} y={335} offset={[-1, 0]} fontFamily={FONT} fontSize={30} fill={MUTED} text="Saved prompts" />
        <Rect ref={chip} x={-365} y={335} width={350} height={72} radius={36} fill="#191726" stroke="#3d3a56" lineWidth={3}>
          <Txt fontFamily={FONT} fontSize={32} fontWeight={650} fill={INK} text="Find broken pages" />
        </Rect>
        <Rect x={0} y={335} width={320} height={72} radius={36} stroke="#3d3a56" lineWidth={3}>
          <Txt fontFamily={FONT} fontSize={32} fontWeight={650} fill={INK} text="Check this page" />
        </Rect>
        <Rect x={350} y={335} width={320} height={72} radius={36} stroke="#3d3a56" lineWidth={3}>
          <Txt fontFamily={FONT} fontSize={32} fontWeight={650} fill={INK} text="Compare regions" />
        </Rect>
      </Rect>

      <Line
        ref={pointer}
        points={[[0, 0], [0, 46], [12, 36], [21, 54], [30, 50], [21, 32], [36, 31]]}
        closed
        fill="#fff"
        stroke="#14102b"
        lineWidth={4}
        lineJoin="round"
        position={[420, 520]}
        opacity={0}
      />

      <Txt ref={step} y={385} fontFamily={FONT} fontSize={30} fontWeight={700} letterSpacing={6} fill={VIOLET} opacity={0} />
      <Txt ref={caption} y={450} fontFamily={FONT} fontSize={50} fontWeight={600} fill={INK} opacity={0} />
    </Rect>,
  );

  function* say(label: string, text: string) {
    yield* all(caption().opacity(0, 0.2), step().opacity(0, 0.2));
    step().text(label);
    caption().text(text);
    yield* all(caption().opacity(1, 0.35), step().opacity(1, 0.35));
  }

  function* press(target: Rect) {
    yield* pointer().scale(0.85, 0.1);
    yield* all(pointer().scale(1, 0.15), target.scale(0.94, 0.1).to(1, 0.15));
  }

  function* work(i: number, seconds: number, context: number) {
    const {row, spin, tick} = rows[i];
    row().y(row().y() + 16);
    yield* all(row().opacity(1, 0.25), row().y(row().y() - 16, 0.25, easeOutCubic));
    yield* all(waitFor(seconds), ctx(context, seconds, easeInOutCubic));
    yield* all(spin().opacity(0, 0.15), tick().scale(1, 0.3, easeOutBack));
  }

  yield loop(() => clock(clock() + 1, 1, linear));

  // 1. The panel opens and the meters fill.
  yield* panel().opacity(1, 0.5);
  yield* all(
    say('ONE CLICK', 'Pick a check and Claude starts'),
    ctx(2, 0.9, easeOutCubic),
    week(18, 0.9, easeOutCubic),
    five(46, 0.9, easeOutCubic),
  );
  yield* all(pointer().opacity(1, 0.2), pointer().position([-350, 268], 0.8, easeInOutCubic));
  yield* press(chip());

  // 2. Claude works, and the meters follow.
  status().text('Claude is working');
  status().fill(VIOLET);
  yield* all(
    live(1, 0.3),
    chip().stroke(VIOLET, 0.3),
    bubble().opacity(1, 0.3),
    pointer().opacity(0, 0.3),
    say('LIVE METERS', 'See each step, and how much of your plan is used'),
  );
  yield five(52, 5, linear);
  yield* work(0, 0.9, 6);
  yield* work(1, 0.9, 11);
  yield* work(2, 0.9, 15);
  yield* work(3, 0.7, 19);

  // 3. The bug is looked over, then uploaded.
  status().text('Connected');
  status().fill('#4fd6a0');
  bug().y(115);
  yield* all(
    live(0, 0.3),
    chip().stroke('#3d3a56', 0.3),
    bug().opacity(1, 0.4),
    bug().y(85, 0.4, easeOutCubic),
    say('YOU DECIDE', 'Look over the bugs, then send them to your sheet'),
  );
  yield* waitFor(0.9);
  pointer().position([700, 330]);
  yield* all(pointer().opacity(1, 0.2), pointer().position([335, 85], 0.7, easeInOutCubic));
  yield* press(upload());
  uploadText().text('Uploaded');
  uploadText().fill('#4fd6a0');
  yield* all(upload().fill('#123a2c', 0.25), pointer().opacity(0, 0.4));
  yield* waitFor(2.4);

  // Fade out so the loop restarts cleanly.
  yield* stage().opacity(0, 0.6);
});
