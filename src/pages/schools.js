// Schools page: speaks to preschools, primary schools, teachers,
// aftercare centres and learning centres about bulk/classroom orders.

import { renderEnquiryForm } from "../components/enquiryForm.js";
import { renderContactSupportNote, renderWhatsappQuoteLink } from "../components/contactSupportNote.js";

export function renderSchools() {
  return `
    <section class="stub-page container">
      <h1 class="stub-page__title">Colouring Books for Schools, Preschools and Sunday Schools</h1>
      <p class="stub-page__text">
        Educational colouring books and creative supplies for preschools,
        primary schools, teachers, aftercare centres and learning centres.
      </p>

      <p>For a preschool class, tell us the ages and number of learners. For Sunday school, tell us whether you prefer Old Testament stories, New Testament stories or both. Include your town and the date you need the books.</p>
      <div class="enquiry-actions">
        <button type="button" class="btn btn--primary" data-action="start-enquiry">Ask for a group quote</button>
        ${renderWhatsappQuoteLink("Hello Seasonedz Group, I would like a quote for a group. Number of learners: ... Ages: ... Books: ... Town: ... Needed by: ...")}
      </div>
      <p>Requesting a quote does not place an order or take payment. <a href="/privacy-policy">How we handle your information</a></p>

      <div class="info-page__body">
        <h2>Which Book Suits Your Group?</h2>
        <div class="group-guide">
          <div>
            <h3>Preschool and Grade R</h3>
            <p>
              The <a href="/product/abc-colouring-book-for-kids-with-fun-facts">ABC Colouring Book</a>
              is made for ages 3 to 7, with letters to trace, pictures to
              colour, fun facts and numbers from 0 to 9. Pair it with
              <a href="/product/rotating-wax-crayons-12-colours">twist-up crayons</a>,
              which need no sharpening.
            </p>
          </div>
          <div>
            <h3>Sunday school and children's church</h3>
            <p>
              The <a href="/product/little-hands-big-faith-old-testament-bible-colouring-book">Old Testament</a>
              and <a href="/product/little-hands-big-faith-new-testament-bible-colouring-book">New Testament</a>
              books are made for ages 6 to 10. Each has 30 Bible stories to
              read, write about, pray over and colour. The
              <a href="/product/bible-colouring-book-bundle">two-book set</a> covers 60 stories.
            </p>
          </div>
          <div>
            <h3>Primary school and aftercare</h3>
            <p>
              For quiet time and early finishers, combine a book for the
              right age with <a href="/category/markers-and-crayons">markers or crayons</a>
              the class can share.
            </p>
          </div>
        </div>
        <p>
          Want to try an activity with your group first? Print our
          <a href="/free-printables">free tracing, counting and Sunday school sheets</a>.
        </p>

        <h2>Built for the Classroom</h2>
        <p>
          Our colouring books are designed with learning in mind, from
          <a href="/category/kids-colouring-books">alphabet and fun fact books for young learners</a>
          to <a href="/category/bible-colouring-books">Bible colouring books</a>
          for Sunday school, church groups and faith based activities.
          They're an easy way to bring a calm, creative activity into a
          busy day.
        </p>

        <h2>Bulk Orders for Schools</h2>
        <p>
          If you need colouring books, markers or crayons for a whole class,
          grade or kids programme, we're happy to discuss bulk pricing.
          Whether you're equipping one classroom or an entire school, or
          looking for educational gifts to hand out, get in touch and
          we'll work out what suits you.
        </p>

        <h2>Ready-Made School Packs</h2>
        <p>
          Our <a href="/product/school-starter-colouring-pack">Old Testament Bible Colouring Book and 24 Acrylic Markers Bundle</a>
          is a ready-made pack for Sunday school and classroom use. Browse
          our full range of
          <a href="/category/bundles">colouring book and marker bundles</a>
          for other book, marker and crayon pairings.
        </p>

        <h2>Who We Work With</h2>
        <ul>
          <li>Preschools and early learning centres</li>
          <li>Primary schools</li>
          <li>Individual teachers and classrooms</li>
          <li>Aftercare centres</li>
          <li>Learning and tutoring centres</li>
          <li>Church groups and Sunday school programmes</li>
          <li>Kids programmes and holiday clubs</li>
        </ul>
      </div>

      <div class="contact-layout">
        <div class="info-page__body">
          <h2>Let's Talk</h2>
          <p>
            Tell us a little about your school, church group or classroom
            and what you're looking for, using the form below or WhatsApp,
            and we'll be in touch to discuss options and pricing.
          </p>
          ${renderContactSupportNote("Prefer to reach us directly?")}
        </div>

        ${renderEnquiryForm({
          heading: "School Enquiry",
          orgLabel: "School / Organisation Name",
          orgPlaceholder: "e.g. Sunnyside Primary School",
          ctaText: "Send School Enquiry",
          idPrefix: "school",
          type: "SCHOOL",
          showQuantityField: true,
          showProvinceField: true,
          messagePlaceholder: "e.g. 30 learners aged 5 to 6, ABC Colouring Book, delivery to Polokwane, needed by 20 January",
        })}
      </div>
    </section>
  `;
}
