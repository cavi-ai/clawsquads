// What the tab's script finds in scope besides its own declarations.

// The tab reads form controls and event targets as the element they are.
interface EventTarget {
  [name: string]: any;
}
interface Element {
  [name: string]: any;
}
interface Node {
  contains(other: any): boolean;
}
interface Window {
  webkitAudioContext?: typeof AudioContext;
}

// Values the server writes in place of each token (readTabChunks).
declare const __TAB_DEFAULT_PRESET__: string;
declare const __TAB_GGUF_FAMILIES__: string[];
declare const __TAB_RESTYLE_VIBE_PRESETS__: string[][];
declare const __TAB_ART_STYLES__: string[][];
declare const __TAB_DEFAULT_ART_STYLE__: string;
declare const __TAB_FUN_NAMES__: string[];
declare const __TAB_TOKENS_PER_TOOL__: number;
