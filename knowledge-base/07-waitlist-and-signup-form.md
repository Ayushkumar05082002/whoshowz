# 07: Waitlist & Sign-up Form

> **Superseded (Dec 2026).** The site no longer uses the Google Form. Every "save my seat" button now opens
> **Froggy**, a chat-style questionnaire backed by Supabase (see the root `README.md`). It covers the old
> form's fields and adds 14 personality questions. This page records the old form for reference.

## CTAs on the site

| Location | Label | Goes to |
|----------|-------|---------|
| Nav bar | Save my seat | Google Form (new tab) |
| Hero, primary | Save my seat | Google Form |
| Hero, secondary | 61 seconds, explained | `#how` (the "How it works" section) |
| Final section | save my seat (next to a `you@email.com` field) | Google Form |
| Footer | waitlist | `#join` (final section) |
| Footer | become a host venue | `#` (goes nowhere) |
| Footer | instagram | https://www.instagram.com/whoshowz/ |
| Footer | whatsapp | `#` (goes nowhere) |

**Form URL:** https://docs.google.com/forms/d/e/1FAIpQLSfujujlFKsHXvsRXVpVEFEooJlogzihRX1QaIvIQIMhZhVC0g/viewform

> The email field in the final section is never sent anywhere. The button is just a link to the Google Form, which asks for the email again.

## Final section copy (verbatim)

- **Headline:** stop scrolling. *start showing up.*
- **Subheading:** join the waitlist — grab a seat the moment we open a table in your city.
- **Placeholder:** you@email.com
- **Button:** save my seat
- **Note:** heads up — this is a **pre-launch waitlist**. the moment we go live in your city, you'll be first in line to take the quick **vibe quiz** and lock in your seat.

---

## The Google Form

- **Form title:** 🎉 Join the WhoShowz Community
- **Internal document name:** "Party Invite"

### Form intro (verbatim)

> Looking to meet new people beyond endless scrolling?
> **WhoShowz** matches you with **4–6 like-minded people** for curated real-life experiences based on your personality and interests.
>
> Think:
> ☕ Café meetups
> 🍽️ dinners
> 🥂 Drinks & social nights
> 🎲 Fun group experiences
>
> Why join?
> - ✨ Personality-based matching
> - 👥 Small, curated groups
> - 📍 Verified public venues
> - 🛡️ Women-only experiences available
> - 🤝 A safe, comfortable way to make genuine connections
>
> Fill out this form to join our WhatsApp community and get early access to upcoming experiences, exclusive invites, and launch updates.
> It only takes a minute. We can't wait to meet you! 🚀
> 💜 We review applications regularly, so keep an eye on your WhatsApp.
> 🔒 Your information is only used to verify your application and help us maintain a safe, high-quality community.
> Check it out : https://www.whoshowz.in/

### Form fields

| # | Question (verbatim) | Type | Required | Options |
|---|---------------------|------|----------|---------|
| 1 | What is your name? | Short answer | Yes | — |
| 2 | WhatsApp Number | Short answer | Yes | — |
| 3 | CITY | Dropdown | Yes | MUJ , JAIPUR · JAIPUR CITY · DELHI · BANGLORE · GURGAON · OTHER |
| 4 | Gender | Checkboxes (more than one can be ticked) | No | Male · Female · Prefer not to say |
| 5 | For Girlies! What kind of experiences are you comfortable joining? | Multiple choice | No | Women-only experiences · Mixed-group experiences · Both |
| 6 | What brings you here? | Multiple choice (one answer only) | No | Meet new people · Make friends · Networking · Explore cafés · Events · Weekend plans · Dating (open to it) · Just curious · Other |
| 7 | Community Rules: Please confirm | Checkbox | Yes | I'll be respectful to everyone. |
| 8 | Please confirm | Checkbox | Yes | I understand harassment or abusive behaviour may lead to removal. |
| 9 | Please confirm | Checkbox | Yes | I won't spam or promote unrelated content. |
| 10 | Please confirm | Checkbox | Yes | I understand this community is for genuine connections. |
| 11 | What is your email address? | Short answer | Yes | — |

**The form does not include** a vibe or personality quiz, age, college or company, or interests. The quiz is saved for when a city goes live.

### Confirmation message (verbatim)

> 🎉 Application Received!
>
> Thanks for applying to join the WhoShowz Community. 💜
>
> We've received your request and will review it within 24–48 hours. If approved, we'll send you the WhatsApp Community invite.
>
> While you wait, stay updated on upcoming experiences, events, and community stories by following us on Instagram:
>
> 📸 https://www.instagram.com/whoshowz
>
> See you soon! ✨
> — Team WhoShowz

---

## The funnel

```
whoshowz.in  ──"Save my seat"──▶  Google Form (11 fields)
                                      │
                                      ▼
                         "Application Received!" + Instagram prompt
                                      │
                               manual review, 24–48 hrs
                                      │
                         approved ─▶ WhatsApp Community invite
                                      │
                          (city goes live) ─▶ vibe quiz ─▶ matched table
                                      │
                                ₹49–99 via UPI ─▶ venue revealed 12 hrs before
```

**Derived:** the site describes the sign-up as a "waitlist", but the form presents it as an **application to a WhatsApp community**. The community is what members actually join today.
