/**
 * Opening scene cards from outside them.
 *
 * Each card keeps its own state and starts closed. A link, a label or a button
 * elsewhere on the page only has to open the element: the card hears of it as
 * it would from a click.
 */
const CARD = "details[data-scene-body]";

export function openSceneCard(sceneId: string): void {
  const card = document.getElementById(`scene-${sceneId}`)?.querySelector<HTMLDetailsElement>(CARD);
  if (card) card.open = true;
}

export function setAllSceneCards(open: boolean): void {
  for (const card of document.querySelectorAll<HTMLDetailsElement>(CARD)) card.open = open;
}

/** For a click anywhere on the page: a link to a scene opens it, or it would lead to a closed card. */
export function openLinkedScene(event: { target: EventTarget | null }): void {
  const link = event.target instanceof Element ? event.target.closest('a[href^="#scene-"]') : null;
  if (link) openSceneCard(link.getAttribute("href")!.slice("#scene-".length));
}