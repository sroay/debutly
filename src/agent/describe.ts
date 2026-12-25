import { fillsOf, type Action, type Fill, type Observation } from "../types";

export function describeAction(action: Action, obs: Observation): string {
  const target = (id: number) => {
    const el = obs.elements.find((e) => e.id === id);
    return el ? `${el.role} "${el.name}"` : `element #${id}`;
  };
  const filled = ({ id, text }: Fill) => {
    const el = obs.elements.find((e) => e.id === id);
    const picks = el && (el.tag === "select" || (el.role === "combobox" && el.tag !== "input" && el.tag !== "textarea"));
    return picks ? `chose "${text}" in ${target(id)}` : `typed "${text}" into ${target(id)}`;
  };
  switch (action.type) {
    case "click":
      return `${action.twice ? "double-clicked" : "clicked"} ${target(action.id)}`;
    case "fill":
      return fillsOf(action).map(filled).join("; ");
    case "upload":
      return action.text && action.file !== "photo"
        ? `uploaded a document they wrote ("${action.text.replace(/\s+/g, " ").trim().slice(0, 80)}…") with ${target(action.id)}`
        : `uploaded the sample ${action.file ?? "file"} with ${target(action.id)}`;
    case "goto":
      return `went to ${action.path}`;
    case "check_email":
      return action.to ? `checked the email of ${action.to}` : "checked email";
    case "press":
      return `pressed ${action.key}`;
    case "back":
      return "went back";
    case "reload":
      return "reloaded the page";
    case "screen":
      return action.size === "phone" ? "switched to a phone's screen" : "switched to a desktop screen";
    case "wait":
      return "waited for the page to load";
    case "done":
      return `finished (${action.success ? "success" : "gave up"}): ${action.note}`;
  }
}
