// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The parts of the rule editor that need neither the canvas nor its store,
 * for screens outside the builder (segments). An entry of its own, so those
 * screens do not load the canvas.
 */
export {
  OPERATOR_LABELS,
  appendAt,
  fieldOptions,
  newRule,
  removeAt,
  replaceAt,
  withOperator,
  type RulePath,
} from "./conditions/rules";
export { matchByName } from "./events/options";
export { SuggestInput, type SuggestInputProps, type SuggestOption } from "./components/SuggestInput";
