// @vitest-environment happy-dom
import { expect, it } from "vitest";

it("has a document", () => {
  document.body.innerHTML = "<button>0</button>";
  const button = document.querySelector("button")!;
  button.addEventListener("click", () => (button.textContent = String(Number(button.textContent) + 1)));
  button.click();
  expect(document.body).toMatchInlineSnapshot(`
    <body>
      <button>
        1
      </button>
    </body>
  `);
});
