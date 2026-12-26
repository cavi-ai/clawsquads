// The tab modules read event targets and query results as the HTML elements they are. Only
// tsconfig.tab.json includes this file.
declare global {
  interface EventTarget {
    closest: any;
    matches: any;
    value: any;
    checked: any;
    dataset: any;
    getAttribute: any;
    focus: any;
    style: any;
    hidden: any;
    disabled: any;
    type: any;
    selectionStart: any;
    selectionEnd: any;
    setSelectionRange: any;
    options: any;
    open: any;
    id: any;
    tagName: any;
    classList: any;
    parentElement: any;
    blur: any;
  }
  interface Element {
    value: any;
    checked: any;
    dataset: any;
    focus: any;
    style: any;
    hidden: any;
    disabled: any;
    type: any;
    selectionStart: any;
    selectionEnd: any;
    setSelectionRange: any;
    options: any;
    open: any;
    width: any;
    height: any;
    getContext: any;
    offsetLeft: any;
    offsetWidth: any;
    close: any;
    showModal: any;
    blur: any;
    click: any;
    readOnly: any;
    src: any;
  }
  interface Window {
    webkitAudioContext: any;
  }
}
export {};
