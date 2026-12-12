/**
 * The lanes' start and end flashes (the timing is shared with the metro map:
 * terminalFlashes). While the animation runs, LanesCanvas draws the start and
 * end places dimmed, like the arcs; a flash shows the line and the place as
 * drawn, at full strength over their dimmed selves: copies of the canvas'
 * own elements (data-arc-id, data-node-id), so heads, dashes and the
 * terminal's icon look exactly as on screen. The lines go into the token
 * layer (drawn into before the tokens), the places into the pulse layer
 * above the nodes.
 */
import type { RefObject } from 'react';
import { flashLines, flashTimes, litFlashes } from './terminalFlashes';
import type { AnimationEffects, Tokens } from './tokenAnimation';
import type { LayoutResult } from './types';

/** A copy of the canvas' element for `attr`=`id`, at opacity `lit`, without its id or hover. */
function copyOf(svg: SVGSVGElement, attr: 'data-arc-id' | 'data-node-id', id: string, lit: number): Element | null {
  const orig = svg.querySelector(`[${attr}="${CSS.escape(id)}"]`);
  if (!orig) return null;
  const copy = orig.cloneNode(true) as Element;
  copy.removeAttribute(attr);
  copy.setAttribute('opacity', String(lit));
  copy.setAttribute('pointer-events', 'none');
  return copy;
}

/** The lanes' flashes for the AnimationPanel (its `effects`). */
export function lanesAnimationEffects(result: LayoutResult, above: RefObject<SVGGElement | null>): AnimationEffects {
  // A two-way line is drawn by one of its arcs only; start and end lines never are two-way.
  const lines = flashLines(result.nodes, result.arcs);
  const clear = () => {
    const g = above.current;
    if (g) while (g.firstChild) g.removeChild(g.firstChild);
  };
  return {
    prepare(tokens: Tokens, showObject?: (object: number) => boolean) {
      const data = flashTimes(lines, tokens, showObject);
      return {
        draw: (below, time, window, fade) => {
          const top = above.current;
          const svg = (top ?? below)?.ownerSVGElement;
          if (!svg) return;
          const lit = litFlashes(data, time, window, fade);
          if (below)
            for (const { line, lit: l } of lit.lines) {
              const copy = copyOf(svg, 'data-arc-id', line.id, l);
              if (copy) below.appendChild(copy);
            }
          if (top) {
            clear();
            for (const [id, l] of lit.places) {
              const copy = copyOf(svg, 'data-node-id', id, l);
              if (copy) top.appendChild(copy);
            }
          }
        },
        clear,
      };
    },
  };
}
