/**
 * The public frame from the page data, which the `(public)` layout puts there for every public page.
 * @param data the page data (`page.data` from `$app/state`)
 * @throws Error when the page is not under the `(public)` layout, so a misplaced public chrome fails loudly
 */
export function frameOf(data: App.PageData): App.PublicFrame {
  if (!data.frame) throw new Error('The public chrome needs the public frame: put the page under src/routes/(hosted)/(public)/');
  return data.frame;
}
