import type { JSX } from 'preact/jsx-runtime'

/**
 * The dashboard's small interface icons, drawn rather than typed. Text characters such as ▶, ✕,
 * ⚠ or ⏸ render differently on every system, and on macOS several of them turn into colour emoji,
 * so a list could mix emoji with line icons. These share the header icons' style (App.tsx, and
 * signalIcons.tsx): a 24-point grid, 2px strokes in currentColor, round ends and joins. They
 * inherit their colour from the text around them and are hidden from screen readers; the control
 * that holds one carries its name (aria-label) or visible text.
 *
 * Several paths are adapted from Lucide (lucide.dev, ISC license), like the signal icons'.
 */

type IconProps = { size?: number; style?: string; class?: string }

function Svg({ size = 12, style, class: cls, children, strokeWidth = 2 }: IconProps & { children: JSX.Element | JSX.Element[]; strokeWidth?: number }) {
  return (
    <svg
      class={cls}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={strokeWidth}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      style={`display:inline-block;vertical-align:middle;flex-shrink:0${style ? ';' + style : ''}`}
    >{children}</svg>
  )
}

const CHEVRON_PATH: Record<'right' | 'down' | 'left' | 'up', string> = {
  right: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  left: 'm15 6-6 6 6 6',
  up: 'm6 15 6-6 6 6',
}

/** Disclosure and step arrows: right for a closed row, down for an open one. */
export function IconChevron({ direction, ...rest }: IconProps & { direction: 'right' | 'down' | 'left' | 'up' }) {
  return <Svg {...rest} strokeWidth={2.5}><path d={CHEVRON_PATH[direction]} /></Svg>
}

/** Close or remove. */
export function IconClose(props: IconProps) {
  return <Svg {...props}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></Svg>
}

/** Something to look at: a triangle with an exclamation mark. */
export function IconWarning(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </Svg>
  )
}

/** Something went wrong or a hard stop was hit: an octagon with a bar, the shape of a stop sign. */
export function IconError(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7.9 2h8.2L22 7.9v8.2L16.1 22H7.9L2 16.1V7.9z" />
      <path d="M8 12h8" />
    </Svg>
  )
}

/** For your information. */
export function IconInfo(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </Svg>
  )
}

/** Done or fine. */
export function IconCheck(props: IconProps) {
  return <Svg {...props} strokeWidth={2.5}><path d="M20 6 9 17l-5-5" /></Svg>
}

/** Off: an empty circle. */
export function IconOff(props: IconProps) {
  return <Svg {...props}><circle cx="12" cy="12" r="8" /></Svg>
}

export function IconPlay(props: IconProps) {
  return <Svg {...props}><path d="M7 4v16l13-8z" /></Svg>
}

export function IconPause(props: IconProps) {
  return <Svg {...props}><path d="M8 5v14" /><path d="M16 5v14" /></Svg>
}

/** Goes somewhere else: an arrow out of the corner. */
export function IconGoTo(props: IconProps) {
  return <Svg {...props}><path d="M7 17 17 7" /><path d="M8 7h9v9" /></Svg>
}

/** The Traces table's Columns menu (Lucide's columns-3): a table with three columns. */
export function IconColumns(props: IconProps) {
  return <Svg {...props}><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /><path d="M15 3v18" /></Svg>
}
