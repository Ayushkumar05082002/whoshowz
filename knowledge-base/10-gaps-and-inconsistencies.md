# 10: Gaps, Inconsistencies & Open Questions

These are problems found while going through the content. Each is rated for how much it could hurt credibility or the sign-up flow: 🔴 high, 🟠 medium, 🟡 low.

## Status in the new landing page (`site/`)

The tables below describe the live whoshowz.in site. Here is where each item stands in the redesign in `site/`.

**Fixed in `site/`**

| # | How |
|---|-----|
| A1 | The FAQ says MUJ is live. The join note now says "waitlist … the moment we open tables in your city", not "pre-launch waitlist". |
| A4 | Only one meaning of 38 is used ("strangers now actual friends"). The hero chip shows "84% came back" instead. |
| A8 | The FAQ now names all five factors (humour, values, energy, age and language), the same list the vibe-quiz section uses. |
| A10 | The safety pillar uses the outdoor patio photo, not the club photo. |
| B1 | Step 03 opens with "₹49–99 over UPI locks your seat." |
| B2 | Nothing typed is lost. (Originally by pre-filling the Google Form; since Dec 2026 the form is gone and Froggy saves every answer as you go.) |
| B3 | The dead "become a host venue" and "whatsapp" links were removed. |
| C1 | The page shows "Bangalore". The form value stays `BANGLORE` so pre-fill still matches the form. |
| C3 | The receipts lead line has no stray space. |

**Still open: these need answers from the team, not code**

| # | What's needed |
|---|---------------|
| A5, A6 | Real figures: 38 friends and 9 chats from 6 tables of 6 don't add up. |
| A7 | Testimonials from MUJ, or confirmation that Gurgaon tables ran. |
| B4 | A real 61-second video, or a new label for the "61 seconds, explained" link. |
| B5 | What "97% table match" measures, or remove the badge. |
| B6 | A privacy policy and terms. The form collects personal data. |
| B7 | A contact email or WhatsApp number for the footer. |
| A2, A3, A9, C4–C6 | Changes to the Google Form itself. |

## A. Contradictions

| # | Issue | Details | Rating |
|---|-------|---------|--------|
| A1 | **Live, or pre-launch?** | The FAQ says "**live** in Manipal University Jaipur". The final CTA says "this is a **pre-launch waitlist** … the moment we go live in your city". | 🟠 |
| A2 | **Group size** | The site says "five strangers" (a table of 6). The form says "**4–6** like-minded people". | 🟡 |
| A3 | **Format** | The site and footer say "weekly **dinners**". The form lists café meetups, drinks and social nights, and fun group experiences. The photos include a club dance floor and a night-time street scene. | 🟡 |
| A4 | **The number 38 means two things** | The hero says "38 strangers already **pulled up**" (attended). The receipts say "38 strangers **now actual friends**". | 🟠 |
| A5 | **38 friends from 6 tables** | Six tables of six seats is at most 36 people, fewer than 38. Unless some tables were larger, or repeat guests are counted, the numbers don't add up. "84% came back for a second table" counts repeat guests, which makes 38 unique people even less likely. | 🟠 |
| A6 | **9 group chats from 6 tables** | "six test-run tables … nine group chats still alive". There are more chats than tables, and the site doesn't explain the extra ones (sub-groups? after-parties?). | 🟡 |
| A7 | **Testimonials from a city that isn't live** | Two of three testimonials are from **Gurgaon**, which the FAQ calls "next" rather than live. | 🟠 |
| A8 | **Matching factors differ** | Step 01 says humour, values and vibe. Step 02 says energy, age and language. The FAQ says humour, values, age and language. The form says personality and interests. | 🟡 |
| A9 | **Waitlist vs. application** | The site says "join the waitlist". The form says "applying to join the WhoShowz **Community**" and promises a WhatsApp invite. These are two different things. | 🟡 |
| A10 | **Image doesn't fit its section** | The "safety isn't a setting" pillar uses a crowded club photo (`night-out.jpg`, alt "safe night out"). That photo undercuts the safety message. | 🟡 |

## B. Broken or incomplete content

| # | Issue | Details | Rating |
|---|-------|---------|--------|
| B1 | **Step 03 starts mid-sentence** | It reads " locks your seat. the venue drops…". The subject (probably "₹49–99" or "a quick UPI payment") is missing. | 🟠 |
| B2 | **The email field does nothing** | The final section has an email field, but the button is just a link to the Google Form. Whatever the user types is lost, and the form asks for the email again. | 🔴 |
| B3 | **Dead links** | "become a host venue" → `#`; "whatsapp" → `#`. | 🟠 |
| B4 | **"61 seconds, explained" has no video** | The button jumps to the text steps. The label suggests a 61-second video or explainer. | 🟡 |
| B5 | **"97% table match" isn't explained** | The site never says what this measures or how. | 🟡 |
| B6 | **No privacy policy or terms** | The form collects name, WhatsApp number, city, gender and email. The site has no privacy or terms page (every other path returns 404). | 🔴 |
| B7 | **No contact details** | The footer "contact" column only says "MUJ · Jaipur". There is no email, phone number or working WhatsApp link. | 🟠 |

## C. Spelling, naming and consistency

| # | Issue | Details |
|---|-------|---------|
| C1 | "Banglore" | Misspelled on the site and the form. Should be "Bangalore" or "Bengaluru". |
| C2 | Inconsistent capitalisation | "Muj" vs. "MUJ"; "gurgaon" vs. "Gurgaon"; "whoShowz" vs. "WhoShowz"; "Save my seat" vs. "save my seat". |
| C3 | Space before a full stop | "six test-run tables . real strangers" (receipts lead line). |
| C4 | Form city options overlap | "MUJ , JAIPUR" and "JAIPUR CITY" are listed as separate options. Delhi is in the form but nowhere on the site. |
| C5 | Form question types | **Gender** uses checkboxes, so more than one answer can be ticked. **What brings you here?** allows only one answer, though several of its options could apply together. |
| C6 | Form's internal name | The Google Form document is named "Party Invite". |
| C7 | Gurgaon / Gurugram | The city's official name is Gurugram; the site uses "Gurgaon". This is a choice to note, not an error. |

## D. Information the site doesn't give

- **Who is behind it:** no founder or team names, and no company details.
- **Age limit:** nothing stated, though the campus focus suggests 18+.
- **How verification works:** "every member verified" is claimed with no method.
- **How venues are checked:** "pre-checked" with no criteria.
- **On-site support:** no mention of a host, moderator or emergency contact.
- **Policies:** nothing on cancellations, refunds, no-shows or the code of conduct (four rules appear only in the form).
- **Schedule:** no day or time of week is given.
- **Price details:** what makes a seat ₹49 versus ₹99; the semester-pass price and what it includes.
- **App:** "before the app" suggests one is coming, but no platform, timeline or name is given.
- **Language matching:** which languages count is not stated.
- **Venue partners:** there is a CTA for host venues but no partner page or benefits.
- **Quiz content:** no sample questions or length ("quick" and "zero cringe" only).

## E. Notes on the photos

- `dinner.jpg` shows a **"WhoShowz" banner** on the restaurant wall, so the photo is staged or edited for the brand. It isn't presented as a candid shot from a test dinner.
- `after-party.jpg` shows a wet city street with a **"BLUES BAR"** neon sign and high-rise towers. The setting doesn't look like MUJ, Jaipur or Gurgaon.
- Each of the four photos is used **twice** with different alt text, so the receipts section reuses the images from the pillars section.

## F. Questions to resolve

1. Is MUJ live, or is everything still pre-launch?
2. What do "38 pulled up" and "38 now friends" each mean, and how do they square with six tables?
3. What should step 03 open with?
4. Should the final email field submit data (for example, pre-fill the form), or be removed?
5. Where should "become a host venue" and "whatsapp" link to?
6. Will there be a privacy policy and terms page?
7. Is the product a weekly dinner, or a mix of formats (cafés, drinks, parties)?
8. What does "97% table match" measure?
