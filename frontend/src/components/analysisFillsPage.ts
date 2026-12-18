/**
 * Views whose card fills the page from md up, 10 px from its edges like a
 * dashboard widget (GridStack's default margin); ProcessOverview makes the
 * scroll area a flex column for them, so the heights pass down without
 * percentages.
 */
export const FILLS_PAGE = new Set<string>(["ocdfg", "processArea", "totemMiner", "occn", "ocPetriNet", "dottedChart"]);
