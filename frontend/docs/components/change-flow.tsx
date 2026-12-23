import type { ReactNode } from 'react';

/**
 * How a change reaches the published content, as a flowchart for readers who don't know Git
 * (guide › getting started › content): one swimlane per role, each saying who sees the change
 * there, and the one decision of the review. Inline SVG coloured from the theme's tokens
 * (`.change-flow` in `app/global.css`), so light and dark need no second picture. The figure
 * is a size container: below 600 px of its own width it shows the vertical drawing instead.
 */

const TEXT = {
  en: {
    you: 'You write',
    reviewers: 'Reviewers',
    publishers: 'Publishers',
    youSee: 'only you see the change',
    reviewersSee: 'they see it once submitted',
    publishersSee: 'everyone, once merged',
    fromReviewers: 'from here: reviewers too',
    fromAll: 'from here: everyone',
    create: ['Create a', 'revision'],
    edit: 'Edit',
    editSub: 'and save',
    submit: ['Submit', 'for review'],
    ok: 'All good?',
    no: 'No: request changes',
    noShort: 'No',
    yes: 'Yes: approve',
    merge: 'Merge',
    mergeSub: 'now applies to all',
    release: 'Release',
    releaseSub: 'PDFs are made',
    releaseSubLong: 'PDFs and portal pages are made',
    back: 'back to the author for more changes',
    more: 'from here more people see the change',
    caption:
      'Who does what, and who sees the change when. Until the merge, the published content doesn’t change; several revisions run side by side without getting in each other’s way. A release then records the state, and its PDFs never change again.',
    label:
      'How a change flows: you create a revision, edit it and submit it for review; until then only you see it. Reviewers ask: all good? No: they request changes, and it goes back to editing. Yes: they approve it. Publishers merge it; from then on it applies to everyone. Then they release, and PDFs are made.',
  },
  de: {
    you: 'Sie schreiben',
    reviewers: 'Prüfende',
    publishers: 'Veröffentlichende',
    youSee: 'nur Sie sehen die Änderung',
    reviewersSee: 'ab dem Einreichen auch sie',
    publishersSee: 'ab dem Zusammenführen alle',
    fromReviewers: 'ab hier: auch Prüfende',
    fromAll: 'ab hier: alle',
    create: ['Überarbeitung', 'anlegen'],
    edit: 'Ändern',
    editSub: 'und speichern',
    submit: ['Zur Prüfung', 'einreichen'],
    ok: 'Alles in Ordnung?',
    no: 'Nein: Änderungen anfordern',
    noShort: 'Nein',
    yes: 'Ja: freigeben',
    merge: 'Zusammenführen',
    mergeSub: 'gilt jetzt für alle',
    release: 'Veröffentlichen',
    releaseSub: 'PDFs entstehen',
    releaseSubLong: 'PDFs und Portalseiten entstehen',
    back: 'zurück an den Autor, zum Weiterändern',
    more: 'ab hier sehen mehr Personen die Änderung',
    caption:
      'Wer was tut, und wer die Änderung wann sieht. Bis zum Zusammenführen ändert sich an den veröffentlichten Inhalten nichts; mehrere Überarbeitungen laufen nebeneinander, ohne sich zu stören. Eine Veröffentlichung hält den Stand danach fest, ihre PDFs ändern sich nicht mehr.',
    label:
      'Ablauf einer Änderung: Sie legen eine Überarbeitung an, ändern sie und reichen sie zur Prüfung ein; bis dahin sehen nur Sie sie. Prüfende fragen: Alles in Ordnung? Nein: Sie fordern Änderungen an, und es geht zurück zum Ändern. Ja: Sie geben frei. Veröffentlichende führen zusammen; ab dann gilt die Änderung für alle. Dann veröffentlichen sie, und PDFs entstehen.',
  },
};

type Text = (typeof TEXT)['en'];
type Kind = 'plain' | 'merge' | 'release';

const BOX_H = 54;

/** A step: its label lines and an optional second line, centred on (cx, cy). */
function Step({
  cx,
  cy,
  w,
  lines,
  sub,
  kind = 'plain',
}: {
  cx: number;
  cy: number;
  w: number;
  lines: string[];
  sub?: string;
  kind?: Kind;
}) {
  const rows = lines.length + (sub ? 1 : 0);
  const top = cy - (rows - 1) * 9 + 5;
  return (
    <g className={`cf-step cf-${kind}`}>
      <rect x={cx - w / 2} y={cy - BOX_H / 2} width={w} height={BOX_H} rx={9} />
      {lines.map((line, i) => (
        <text
          key={line}
          x={cx}
          y={top + i * 18}
          className="cf-h"
          textAnchor="middle"
        >
          {line}
        </text>
      ))}
      {sub ? (
        <text
          x={cx}
          y={top + lines.length * 18}
          className="cf-s"
          textAnchor="middle"
        >
          {sub}
        </text>
      ) : null}
    </g>
  );
}

function Decision({
  cx,
  cy,
  hw,
  hh,
  label,
}: {
  cx: number;
  cy: number;
  hw: number;
  hh: number;
  label: string;
}) {
  return (
    <g className="cf-step cf-plain">
      <polygon
        points={`${cx},${cy - hh} ${cx + hw},${cy} ${cx},${cy + hh} ${cx - hw},${cy}`}
      />
      <text x={cx} y={cy + 5} className="cf-h" textAnchor="middle">
        {label}
      </text>
    </g>
  );
}

/** Arrowheads; `id` keeps the two drawings' markers apart. */
function Markers({ id }: { id: string }) {
  return (
    <defs>
      {(['line', 'no', 'yes'] as const).map((k) => (
        <marker
          key={k}
          id={`${id}-${k}`}
          viewBox="0 0 10 10"
          refX={8}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto-start-reverse"
        >
          <path d="M0,0 L10,5 L0,10 z" className={`cf-head-${k}`} />
        </marker>
      ))}
    </defs>
  );
}

function Svg({
  viewBox,
  label,
  className,
  children,
}: {
  viewBox: string;
  label: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <svg viewBox={viewBox} role="img" aria-label={label} className={className}>
      {children}
    </svg>
  );
}

function Wide({ t }: { t: Text }) {
  const m = (k: string) => `url(#cf-w-${k})`;
  const lanes = [
    [40, t.you, t.youSee],
    [154, t.reviewers, t.reviewersSee],
    [268, t.publishers, t.publishersSee],
  ] as const;
  return (
    <Svg viewBox="0 36 670 346" label={t.label} className="cf-wide">
      <Markers id="cf-w" />
      {lanes.map(([y, role, sees]) => (
        <g key={role}>
          <rect
            x={0}
            y={y}
            width={670}
            height={110}
            rx={10}
            className="cf-lane"
          />
          <text x={16} y={y + 23}>
            <tspan className="cf-role">{role}</tspan>
            <tspan className="cf-see"> · {sees}</tspan>
          </text>
        </g>
      ))}
      <line
        x1={170}
        y1={105}
        x2={189}
        y2={105}
        className="cf-line"
        markerEnd={m('line')}
      />
      <line
        x1={330}
        y1={105}
        x2={349}
        y2={105}
        className="cf-line"
        markerEnd={m('line')}
      />
      <line
        x1={420}
        y1={132}
        x2={420}
        y2={177}
        className="cf-line"
        markerEnd={m('line')}
      />
      <path d="M345,216 H260 V135" className="cf-no" markerEnd={m('no')} />
      <text x={337} y={238} className="cf-no-text" textAnchor="end">
        {t.no}
      </text>
      <line
        x1={420}
        y1={252}
        x2={420}
        y2={300}
        className="cf-yes"
        markerEnd={m('yes')}
      />
      <text x={430} y={280} className="cf-yes-text">
        {t.yes}
      </text>
      <line
        x1={490}
        y1={330}
        x2={509}
        y2={330}
        className="cf-line"
        markerEnd={m('line')}
      />
      <Step cx={100} cy={105} w={140} lines={t.create} />
      <Step cx={260} cy={105} w={140} lines={[t.edit]} sub={t.editSub} />
      <Step cx={420} cy={105} w={140} lines={t.submit} />
      <Decision cx={420} cy={216} hw={75} hh={36} label={t.ok} />
      <Step
        cx={420}
        cy={330}
        w={140}
        lines={[t.merge]}
        sub={t.mergeSub}
        kind="merge"
      />
      <Step
        cx={580}
        cy={330}
        w={140}
        lines={[t.release]}
        sub={t.releaseSub}
        kind="release"
      />
    </Svg>
  );
}

function Tall({ t }: { t: Text }) {
  const m = (k: string) => `url(#cf-t-${k})`;
  const c = 170;
  const w = 230;
  return (
    <Svg viewBox="0 0 340 570" label={t.label} className="cf-tall">
      <Markers id="cf-t" />
      <text x={336} y={18} className="cf-see" textAnchor="end">
        {t.youSee}
      </text>
      <text x={55} y={44} className="cf-role-small">
        {t.you}
      </text>
      <line
        x1={c}
        y1={104}
        x2={c}
        y2={117}
        className="cf-line"
        markerEnd={m('line')}
      />
      <line
        x1={c}
        y1={172}
        x2={c}
        y2={185}
        className="cf-line"
        markerEnd={m('line')}
      />
      <line x1={0} y1={262} x2={340} y2={262} className="cf-divider" />
      <text x={336} y={280} className="cf-see cf-halo" textAnchor="end">
        {t.fromReviewers}
      </text>
      <line
        x1={c}
        y1={240}
        x2={c}
        y2={290}
        className="cf-line"
        markerEnd={m('line')}
      />
      <text x={55} y={290} className="cf-role-small">
        {t.reviewers}
      </text>
      <path d="M85,330 H22 V145 H50" className="cf-no" markerEnd={m('no')} />
      <text x={30} y={320} className="cf-no-text">
        {t.noShort}
      </text>
      <line
        x1={c}
        y1={366}
        x2={c}
        y2={416}
        className="cf-yes"
        markerEnd={m('yes')}
      />
      <text x={c + 10} y={390} className="cf-yes-text">
        {t.yes}
      </text>
      <text x={55} y={412} className="cf-role-small">
        {t.publishers}
      </text>
      <line x1={0} y1={494} x2={340} y2={494} className="cf-divider" />
      <text x={336} y={488} className="cf-see cf-halo" textAnchor="end">
        {t.fromAll}
      </text>
      <line
        x1={c}
        y1={472}
        x2={c}
        y2={506}
        className="cf-line"
        markerEnd={m('line')}
      />
      <Step cx={c} cy={77} w={w} lines={[t.create.join(' ')]} />
      <Step cx={c} cy={145} w={w} lines={[t.edit]} sub={t.editSub} />
      <Step cx={c} cy={213} w={w} lines={[t.submit.join(' ')]} />
      <Decision cx={c} cy={330} hw={85} hh={36} label={t.ok} />
      <Step
        cx={c}
        cy={445}
        w={w}
        lines={[t.merge]}
        sub={t.mergeSub}
        kind="merge"
      />
      <Step
        cx={c}
        cy={535}
        w={w}
        lines={[t.release]}
        sub={t.releaseSubLong}
        kind="release"
      />
    </Svg>
  );
}

export function ChangeFlow({ lang = 'en' }: { lang?: string }) {
  const t = lang === 'de' ? TEXT.de : TEXT.en;
  return (
    <figure className="change-flow not-prose my-8">
      <Wide t={t} />
      <Tall t={t} />
      <ul className="cf-legend">
        <li>
          <svg viewBox="0 0 22 14" aria-hidden="true">
            <line x1={1} y1={7} x2={21} y2={7} className="cf-no" />
          </svg>
          {t.back}
        </li>
        <li className="cf-tall-only">
          <svg viewBox="0 0 22 14" aria-hidden="true">
            <line x1={1} y1={7} x2={21} y2={7} className="cf-divider" />
          </svg>
          {t.more}
        </li>
      </ul>
      <figcaption>{t.caption}</figcaption>
    </figure>
  );
}
