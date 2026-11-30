import {Circle, makeScene2D, Rect, Txt} from '@motion-canvas/2d';
import {
  all,
  createRef,
  easeInOutCubic,
  easeOutBack,
  loop,
  sequence,
  waitFor,
} from '@motion-canvas/core';

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const VIOLET = '#9b85ff';
const INK = '#efedf9';
const MUTED = '#9d9ab4';

// Widths of the fake lines of code in the editor, and their colours.
const CODE = [
  {w: 420, c: '#9b85ff', indent: 0},
  {w: 560, c: '#4a4766', indent: 40},
  {w: 380, c: '#4fd6a0', indent: 40},
  {w: 620, c: '#4a4766', indent: 40},
  {w: 300, c: '#f2b955', indent: 80},
  {w: 500, c: '#4a4766', indent: 80},
  {w: 240, c: '#9b85ff', indent: 0},
];

export default makeScene2D(function* (view) {
  const stage = createRef<Rect>();
  const step = createRef<Txt>();
  const caption = createRef<Txt>();
  const editor = createRef<Rect>();
  const cursor = createRef<Rect>();
  const browser = createRef<Rect>();
  const badge = createRef<Rect>();
  const docker = createRef<Rect>();
  const dockerLabel = createRef<Txt>();
  const watch = createRef<Rect>();
  const watchDot = createRef<Circle>();
  const lines: Rect[] = [];

  view.add(
    <Rect ref={stage} width={1920} height={1080} fill="#0e0d17">
      <Txt
        ref={step}
        y={-455}
        fontFamily={FONT}
        fontSize={30}
        fontWeight={700}
        letterSpacing={6}
        fill={VIOLET}
        opacity={0}
      />

      {/* Your editor */}
      <Rect
        ref={editor}
        x={-120}
        y={-40}
        width={1120}
        height={620}
        radius={24}
        fill="#191726"
        stroke="#2c2a40"
        lineWidth={3}
        opacity={0}
        clip
      >
        <Rect y={-275} width={1120} height={70} fill="#211f31" />
        <Circle x={-510} y={-275} size={20} fill="#ff8088" />
        <Circle x={-476} y={-275} size={20} fill="#f2b955" />
        <Circle x={-442} y={-275} size={20} fill="#4fd6a0" />
        <Txt
          y={-275}
          fontFamily={FONT}
          fontSize={26}
          fill={MUTED}
          text="Your work"
        />
        {CODE.map((line, i) => (
          <Rect
            ref={node => {
              lines[i] = node;
            }}
            x={-500 + line.indent}
            y={-180 + i * 62}
            offset={[-1, 0]}
            width={0}
            height={22}
            radius={11}
            fill={line.c}
          />
        ))}
        <Rect
          ref={cursor}
          x={-500}
          y={-180}
          offset={[-1, 0]}
          width={5}
          height={36}
          radius={2}
          fill={INK}
        />
      </Rect>

      {/* Where the hidden browser will live */}
      <Rect
        ref={docker}
        x={560}
        y={-60}
        width={660}
        height={470}
        radius={32}
        stroke={VIOLET}
        lineWidth={4}
        lineDash={[20, 16]}
        fill="#9b85ff14"
        opacity={0}
      />
      <Txt
        ref={dockerLabel}
        x={560}
        y={-335}
        fontFamily={FONT}
        fontSize={30}
        fontWeight={650}
        fill={VIOLET}
        text="Hidden, inside Docker"
        opacity={0}
      />

      {/* The browser Claude tests in */}
      <Rect
        ref={browser}
        x={180}
        y={30}
        width={980}
        height={600}
        radius={24}
        fill="#f5f4fa"
        shadowColor="#000000aa"
        shadowBlur={80}
        shadowOffsetY={30}
        scale={0}
        clip
      >
        <Rect y={-262} width={980} height={76} fill="#e3e1ec" />
        <Rect x={20} y={-262} width={720} height={44} radius={22} fill="#fff" />
        <Txt
          x={20}
          y={-262}
          fontFamily={FONT}
          fontSize={24}
          fill="#6a6780"
          text="Claude is testing a page"
        />
        <Rect x={-250} y={-130} width={400} height={44} radius={12} fill="#6d4aff" />
        <Rect x={-150} y={-50} width={600} height={24} radius={12} fill="#cfccdd" />
        <Rect x={-200} y={0} width={500} height={24} radius={12} fill="#cfccdd" />
        <Rect x={-235} y={130} width={430} height={170} radius={18} fill="#e3e1ec" />
        <Rect x={235} y={130} width={430} height={170} radius={18} fill="#e3e1ec" />
      </Rect>

      <Rect
        ref={badge}
        x={180}
        y={-330}
        width={420}
        height={72}
        radius={36}
        fill="#43191d"
        stroke="#ff8088"
        lineWidth={3}
        scale={0}
      >
        <Txt
          fontFamily={FONT}
          fontSize={30}
          fontWeight={650}
          fill="#ff8088"
          text="Keyboard focus stolen"
        />
      </Rect>

      <Rect
        ref={watch}
        x={560}
        y={245}
        width={520}
        height={76}
        radius={38}
        fill="#191726"
        stroke="#2c2a40"
        lineWidth={3}
        opacity={0}
      >
        <Circle ref={watchDot} x={-215} size={20} fill="#4fd6a0" />
        <Txt
          x={20}
          fontFamily={FONT}
          fontSize={28}
          fill={INK}
          text="You can still watch it live"
        />
      </Rect>

      <Txt
        ref={caption}
        y={430}
        fontFamily={FONT}
        fontSize={50}
        fontWeight={600}
        fill={INK}
        opacity={0}
      />
    </Rect>,
  );

  function* say(label: string, text: string) {
    yield* all(caption().opacity(0, 0.25), step().opacity(0, 0.25));
    step().text(label);
    caption().text(text);
    yield* all(caption().opacity(1, 0.4), step().opacity(1, 0.4));
  }

  function* type(from: number, to: number) {
    for (let i = from; i < to; i++) {
      const line = CODE[i];
      cursor().position([-500 + line.indent, -180 + i * 62]);
      yield* all(
        lines[i].width(line.w, line.w / 900),
        cursor().x(-500 + line.indent + line.w + 10, line.w / 900),
      );
      yield* waitFor(0.12);
    }
  }

  // Blink the typing cursor and pulse the "live" dot for the whole scene.
  yield loop(() => cursor().opacity(0.15, 0.35).to(1, 0.35));
  yield loop(() => watchDot().opacity(0.3, 0.6).to(1, 0.6));

  // 1. You are working.
  yield* editor().opacity(1, 0.5);
  yield* say('THE PROBLEM', 'You are in the middle of your work');
  yield* type(0, 3);

  // 2. The test browser pops up over it.
  yield* all(
    browser().scale(1, 0.45, easeOutBack),
    editor().opacity(0.3, 0.45),
    say('THE PROBLEM', 'Claude opens a browser on top of it'),
  );
  yield* badge().scale(1, 0.35, easeOutBack);
  yield* waitFor(1.6);

  // 3. Shadow Browser moves it out of the way.
  yield* all(
    say('THE FIX', 'Shadow Browser runs it out of sight'),
    badge().scale(0, 0.3),
    docker().opacity(1, 0.6),
    dockerLabel().opacity(1, 0.6),
  );
  yield* all(
    browser().position([560, -60], 0.9, easeInOutCubic),
    browser().scale(0.56, 0.9, easeInOutCubic),
    browser().shadowBlur(0, 0.9),
    browser().shadowOffset([0, 0], 0.9),
    editor().x(-500, 0.9, easeInOutCubic),
    editor().scale(0.72, 0.9, easeInOutCubic),
    editor().opacity(1, 0.9),
  );

  // 4. You keep working, and can still look in.
  yield* sequence(
    0.3,
    say('THE FIX', 'You keep typing. Claude keeps testing.'),
    watch().opacity(1, 0.5),
    type(3, 7),
  );
  yield* waitFor(2.2);

  // Fade out so the loop restarts cleanly.
  yield* stage().opacity(0, 0.6);
});
