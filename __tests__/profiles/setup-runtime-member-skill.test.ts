import { expect, it } from "vitest";

it("resolves the template bundle when the member skill loads first", async () => {
  const { MEMBER_SKILL_PATH } = await import("../../src/profiles/member/member-skill.js");
  const { MEMBER_SKILL_BUNDLE } = await import("../../src/templates/template-package.js");

  expect(MEMBER_SKILL_BUNDLE).toBe("skills/clawsquads-member");
  expect(MEMBER_SKILL_PATH).toBe(`${MEMBER_SKILL_BUNDLE}/SKILL.md`);
});
