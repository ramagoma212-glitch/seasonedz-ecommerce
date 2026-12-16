// Milestone 213: free activity sheets for parents, teachers and Sunday
// school leaders. No sign-up wall: the sheets open straight away.
import { withBase } from "../js/paths.js";
import { printables } from "../data/printables.js";
import { renderNewsletterSection } from "../components/newsletterSignup.js";

function renderPrintable({ file, title, audience, description, product }) {
  return `
    <article class="card printable-card">
      <a class="printable-card__preview" href="${withBase(`/printables/${file}.pdf`)}" target="_blank" rel="noopener" data-printable="${file}" aria-label="Open the ${title} sheet (PDF, opens in a new tab)">
        <img src="${withBase(`/printables/${file}.webp`)}" alt="Preview of the ${title} printable sheet" width="480" height="678" loading="lazy" decoding="async" />
      </a>
      <div class="printable-card__body">
        <p class="product-card__category">${audience}</p>
        <h2 class="printable-card__title">${title}</h2>
        <p>${description}</p>
        <a class="btn btn--primary btn--block" href="${withBase(`/printables/${file}.pdf`)}" target="_blank" rel="noopener" data-printable="${file}">Print This Sheet (PDF)</a>
        <p class="printable-card__more"><a href="${product.href}">${product.label}</a></p>
      </div>
    </article>
  `;
}

export function renderFreePrintables() {
  return `
    <section class="stub-page container">
      <h1 class="stub-page__title">Free Printable Colouring Pages and Tracing Worksheets</h1>
      <p class="stub-page__text">
        Four original A4 sheets for home, the classroom and Sunday school.
        Free to open and print, with no sign-up needed.
      </p>

      <div class="printable-grid">
        ${printables.map(renderPrintable).join("")}
      </div>

      <div class="info-page__body">
        <h2>Printing Tips</h2>
        <ul>
          <li>Print on A4 at 100% or "fit to page". All the sheets are black and white, so they use very little ink.</li>
          <li>Crayons and pencils work well on ordinary paper. If you are using markers, put a spare sheet underneath.</li>
          <li>Slip the tracing sheet into a clear plastic sleeve and use a wipeable marker to practise it again and again.</li>
        </ul>

        <h2>Using Them With a Group</h2>
        <p>
          You are welcome to make as many copies as you need for your own
          class, aftercare or Sunday school. Please don't sell the sheets or
          upload them elsewhere; share the link to this page instead.
        </p>
        <p>
          Need a full book for every child? See
          <a href="/schools">colouring books for schools, preschools and Sunday schools</a>
          and ask for a group quote.
        </p>
      </div>
    </section>
    ${renderNewsletterSection()}
  `;
}
