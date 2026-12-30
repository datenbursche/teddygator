/** Where the source of this program lives. The licence asks that everybody who uses a copy can find it. */
export const SOURCE_URL = "https://github.com/datenbursche/teddygator";
/** How many looks a chip may stay unidentified before the page names the TeddyCloud setting that is usually behind it. One look takes about a second. */
export const UNSURE_LOOKS = 8;
/** Counted over the whole visit: taking the chip off and putting it back must not start the count again, or the hint would never come. */
export const nameTheSetting = (looksUnsure: number) => looksUnsure >= UNSURE_LOOKS;
