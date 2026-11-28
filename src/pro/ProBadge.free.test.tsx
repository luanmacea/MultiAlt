import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("./edition", () => ({ IS_PRO_BUILD: false }));

import { ProBadge } from "./ProBadge";
import { publishLicenseStatus } from "./licenseWatch";
import { publishShowProTags } from "./proTags";

afterEach(() => {
  cleanup();
  publishShowProTags(true);
  publishLicenseStatus(null);
});

describe("Show PRO tags (free build)", () => {
  it("never hides the tag, whatever the setting says", () => {
    publishShowProTags("false");
    publishLicenseStatus({
      proBuild: false, state: "active", reason: null, plan: null,
      licenseExpiresAt: null, passExpiresAt: null, checkedAt: null, refreshDue: false,
    });
    render(<ProBadge feature="live" />);
    expect(document.querySelectorAll('[data-testid="pro-badge"]')).toHaveLength(1);
  });
});
