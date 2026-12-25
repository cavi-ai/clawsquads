import { FONT_FACE_CSS } from "../data/fonts.js";
import { STYLE_TOKENS_AND_BASE } from "./panel-style/tokens-and-base.js";
import { STYLE_CHROME_AND_DRAWER } from "./panel-style/chrome-and-drawer.js";
import { STYLE_SQUAD_AND_MEMBERS } from "./panel-style/squad-and-members.js";
import { STYLE_BOARD_AND_RESULTS } from "./panel-style/board-and-results.js";
import { STYLE_LIBRARY_AND_KANBAN } from "./panel-style/library-and-kanban.js";
import { STYLE_CREATE_AND_DIALOGS } from "./panel-style/create-and-dialogs.js";
import { STYLE_SOFT_THEME } from "./panel-style/soft-theme.js";
import { STYLE_HOME_CAMP } from "./panel-style/home-camp.js";
import { STYLE_JOURNEY } from "./panel-style/journey/journey.js";
import { STYLE_JOURNEY_BATTLE } from "./panel-style/journey/journey-battle.js";
import { STYLE_JOURNEY_THEATER } from "./panel-style/journey/journey-theater.js";
import { STYLE_JOURNEY_EDGES } from "./panel-style/journey/journey-edges.js";
import { STYLE_PROPOSALS_AND_LOADOUT } from "./panel-style/proposals-and-loadout.js";
import { STYLE_RECORDS } from "./panel-style/records.js";
import { STYLE_WORKSHOP } from "./panel-style/workshop.js";
import { STYLE_SWARM_OVERVIEW } from "./panel-style/swarm-overview.js";
import { STYLE_AGENT_CARD_MODAL } from "./panel-style/agent-card-modal.js";

// Panel stylesheet: shared tokens and base rules, one block per view (selectors scoped under the view
// id), then the shell chrome (view switcher, drawer). The page starts with the bundled font faces.
// Type roles: the DISPLAY face (--font-display) is only the JOURNEY percent and the victory banner, at 20px or
// larger; the squad name, view titles and every other label use the CONTENT face (--font-content) in sentence case.
// Soft, hairline skins (Campfire) get their surfaces from the final block, gated on the .soft root class.
export const PANEL_STYLE =
  FONT_FACE_CSS +
  "\n" +
  [
    STYLE_TOKENS_AND_BASE,
    STYLE_CHROME_AND_DRAWER,
    STYLE_SQUAD_AND_MEMBERS,
    STYLE_BOARD_AND_RESULTS,
    STYLE_RECORDS,
    STYLE_WORKSHOP,
    STYLE_LIBRARY_AND_KANBAN,
    STYLE_CREATE_AND_DIALOGS,
    STYLE_SOFT_THEME,
    STYLE_HOME_CAMP,
    STYLE_JOURNEY,
    STYLE_JOURNEY_BATTLE,
    STYLE_JOURNEY_THEATER,
    STYLE_JOURNEY_EDGES,
    STYLE_PROPOSALS_AND_LOADOUT,
    STYLE_SWARM_OVERVIEW,
    STYLE_AGENT_CARD_MODAL,
  ].join("");
