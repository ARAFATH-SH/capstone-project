import { render, screen, within } from "@testing-library/react";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import PublicLayout from "./layout";

jest.mock("next/navigation", () => ({ usePathname: () => "/login" }));

describe("PublicLayout", () => {
  // Landing, sign-in, sign-up, check-email, verify, forgot and reset password, and unsubscribe
  // all render inside this layout, so each shows the colour horizontal logo on white
  // (design/screens/Auth.html, Landing.html).
  it("puts the colour ScholarTie logo, linking to the start page, in the header of every signed-out page", () => {
    const { container } = render(
      <PublicLayout params={Promise.resolve({})}>
        <p>page</p>
      </PublicLayout>,
    );
    const header = container.querySelector("header") as HTMLElement;
    const logo = within(header).getByRole("img", { name: "ScholarTie" });
    expect(logo.getAttribute("data-logo")).toBe("horizontal");
    expect(within(header).getByRole("link", { name: "ScholarTie" }).getAttribute("href")).toBe("/");
    expect(screen.getByText("page")).toBeTruthy();
  });

  it("holds the sign-in, sign-up, verify and reset pages", () => {
    const pages = readdirSync(join(__dirname, "(auth)"));
    for (const page of ["login", "register", "check-email", "verify-email", "forgot-password", "reset-password"]) {
      expect(pages).toContain(page);
    }
  });
});
