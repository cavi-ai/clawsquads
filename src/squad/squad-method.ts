// The team method as data: one rule per row, each a pure check over a manifest and whatever the
// caller could learn about the host. `runSquadDoctor` (squad-doctor.ts) runs the table; init, the
// tab's save, and the builder tools all call that, so a rule added here reaches every entry point.
import type { MethodRule } from "./method/squad-method-kit.js";
import { FITNESS_RULES } from "./method/squad-method-fitness.js";
import { HOST_RULES } from "./method/squad-method-host.js";
import { SANDBOX_RULES } from "./method/squad-method-sandbox.js";
import { TEAM_RULES } from "./method/squad-method-team.js";
import { WORKFLOW_RULES } from "./method/squad-method-workflow.js";

export type { DoctorContext, DoctorFinding, DoctorSeverity, MethodRule, RuleFinding } from "./method/squad-method-kit.js";

/** Every rule, in the order the doctor reports them. */
export const SQUAD_METHOD: readonly MethodRule[] = [...TEAM_RULES, ...SANDBOX_RULES, ...HOST_RULES, ...WORKFLOW_RULES, ...FITNESS_RULES];
