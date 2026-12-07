Assessment করার সহজ গাইড

Factory Floor Traffic \& Bay Interlock System  |  সময়: ৫–৬ ঘণ্টা

১. কী বানাতে হবে?

একটি কারখানার ভেতরে চারদিক থেকে গাড়ি আসে। আপনার ওয়েব অ্যাপ ঠিক করবে কোন দিকের গাড়ি কখন চলবে। Dashboard থেকে গাড়ি আসা, চলে যাওয়া, emergency vehicle ও controller-এর সমস্যা simulate করা যাবে। বাস্তব hardware লাগবে না।

উদাহরণ: উত্তর–দক্ষিণের (NS) গাড়ি চলছে। পূর্ব–পশ্চিমে (EW) emergency vehicle এলে NS সরাসরি বন্ধ করে EW green করা যাবে না। প্রথমে ৫ সেকেন্ড yellow, তারপর ২ সেকেন্ড সব red, তারপর নিরাপদ হলে EW green হবে।

২. কোন technology ব্যবহার করবেন?

React + Vite (Frontend), Node.js + Express (Backend), SQLite (Database)। JavaScript ব্যবহার করলেই হবে। Assessment-এ PostgreSQL, MySQL অথবা SQLite গ্রহণযোগ্য। তাই PostgreSQL না জানলেও সমস্যা নেই। SQLite একটি স্থানীয় database file-এ data রাখে; আলাদা database server সেটআপ করতে হয় না। MongoDB ব্যবহার করবেন না, কারণ এটি অনুমোদিত তালিকায় নেই।

৩. Antigravity-তে কাজ শুরু করুন (প্রথম ৩০ মিনিট)

•  Node.js LTS ও Git ইনস্টল আছে কি না Terminal-এ node -v, npm -v এবং git --version দিয়ে দেখুন। Antigravity ইনস্টল না থাকলে antigravity.google/download থেকে নিন।

•  factory-traffic নামে নতুন folder তৈরি করে Antigravity-তে খুলুন। Assessment PDF-টি folder-এর ভেতরে রাখুন। Agent chat খুলুন। PDF পড়তে না পারলে PDF-এর সব text copy করে assessment.md নামে file-এ রাখুন।

•  নিচের Prompt 1 দিন। Plan দেখে বুঝে তারপর পরের পৃষ্ঠার Prompt 2 দিন। Terminal command বা file change অনুমোদন করার আগে দেখে নিন।

Prompt 1 — Requirements বুঝে plan তৈরি

Read the assessment PDF in this workspace (or assessment.md). Explain it in simple Bangla for a MERN fresher. Plan a 5–6 hour solution using React/Vite, Express, JavaScript and SQLite. Separate REST routes, pure domain engine, persistence and simulated controller. List mandatory features, APIs, acceptance tests and assumptions. Choose the simplest workable approach. Do not code yet. Ask me only about genuine blockers.

অগ্রাধিকার: আগে নিরাপদ ও কার্যকর Backend, পরে Dashboard। সময় শেষ হলে অসম্পূর্ণ অংশ README-তে লিখে জমা দিন। Partial submission গ্রহণযোগ্য।



Backend ও Dashboard তৈরি

৪. Backend তৈরি করুন (প্রায় ২–২.৫ ঘণ্টা)

একই Antigravity chat-এ নিচের prompt দিন। Domain engine মানে signal-এর সিদ্ধান্ত নেওয়ার logic; এটি Express বা React ছাড়াও test করা যাবে। Concurrency মানে একসাথে অনেক request এলেও ভুল signal না হওয়া। ACK মানে controller command কার্যকর করার confirmation।

Prompt 2 — Backend implementation

Implement the approved backend plan and all required APIs from the assessment. Use SQLite with automatic schema initialization, transactions and persistent junction state, queues, processed event IDs and append-only audit logs. Keep REST, pure domain engine, database and controller adapter separate. Support dynamic junction IDs. Validate telemetry, deduplicate event\_id, handle stale sequence\_no safely and never allow negative queues. Serialize events, timer callbacks and ACKs per junction in a single-process queue. Enforce mutually exclusive NS/EW greens, 5s YELLOW then 2s ALL\_RED, no raw state writes, and non-blocking timers. Track desired vs actual signals; match ACKs to commands, handle NACK/OFFLINE/late ACK/timeout and enter fail-safe on faults; never allow a new green without verified clearance. Implement deterministic queue/priority/wait/starvation scoring, emergency preemption, manual override arbitration and expiration. Document assumptions and safe restart behavior. Add domain tests. Run the backend and tests, fix failures, and explain the main files in Bangla. Do not claim untested features.

Agent কাজ শেষ করলে Terminal-এর error দেখুন। কোনো error থাকলে পুরো error দিয়ে বলুন: “Find the root cause, fix it, rerun the failing test, and explain the fix in simple Bangla.” এরপর সফল API response ও test result নিজে দেখুন।

৫. Frontend তৈরি করুন (প্রায় ১–১.৫ ঘণ্টা)

Backend চললে একই chat-এ পরের prompt দিন। UI সুন্দর করার আগে দেখবেন প্রতিটি button সত্যিই API call করছে কি না।

Prompt 3 — Operator Dashboard

Build a simple responsive React/Vite operator console connected to the real Express API, with polling for live updates. Show a visual NS/EW intersection, desired and actual signals separately, queue counts, current mode and controller status. Add vehicle arrival/clearance, emergency, manual green/return to automatic, ACK/NACK/OFFLINE/delayed ACK controls, and a one-click concurrent stress test sending 4–5 rapid real API requests. Add filterable audit history by event type/direction/mode, junction creation and switching, loading/disabled states and error banners. No mock-only UI. Run both servers, check the UI in a browser and fix integration errors. Provide exact start commands and URLs.

Agent যে local URL দেবে (যেমন http://localhost:5173), browser-এ খুলে Dashboard নিজে ব্যবহার করে দেখুন। Port ভিন্ন হতে পারে।



Test, README ও Submission

৬. নিজে যাচাই করুন (প্রায় ১ ঘণ্টা)

Dashboard থেকে নিচের কাজগুলো করে দেখুন। শুধু UI দেখে নয়, actual signal এবং audit history-ও মিলিয়ে দেখবেন।

•  NS green থাকলে EW request দিন: yellow ৫ সেকেন্ড → সব red ২ সেকেন্ড → EW green; দুই phase কখনো একসাথে green নয়।

•  একই event\_id দুবার, পুরোনো sequence\_no ও ভুল payload পাঠান: duplicate count হবে না, queue negative হবে না।

•  Manual mode-এ emergency দিন: নিরাপদ clearance মেনে emergency priority কাজ করবে। Manual expiry ও conflicting commands যাচাই করুন।

•  NACK, OFFLINE, delayed ACK বা timeout দিন: DEGRADED/FAIL\_SAFE হবে; confirmation ছাড়া নতুন green হবে না।

•  Concurrent Stress Test চাপুন; Junction B তৈরি/পরিবর্তন করুন; server restart করে queues, mode ও audit history যাচাই করুন।

Prompt 4 — Final testing ও documentation

Run automated domain and API tests and verify all dashboard flows against the original assessment, including duplicate/stale events, invalid input, timing, simultaneous requests, emergency/manual conflicts, starvation, controller failures and restart mid-transition. Fix real failures; never weaken safety rules. Create API documentation or a Postman collection covering every required endpoint with sample payloads. Write README.md with prerequisites, install/run/test commands and these six mandatory sections: Architecture \& Concurrency Strategy; Scheduling \& State Machine (formula); Crash Recovery Protocol; Assumptions / Questions / Requirement Issues; Implementation Status \& Next Steps; AI / Tool Usage. Clearly distinguish tested, partial and missing features. Explain the code and test results in simple Bangla so I can defend the implementation. Check .gitignore and remove secrets from tracked files.

৭. GitHub-এ জমা দিন (শেষ ৩০ মিনিট)

GitHub-এ নতুন repository তৈরি করুন। Agent-কে Git setup ও push করার commands দিতে বলুন; নিজের account দিয়ে push করুন। Source code, README.md এবং API docs/collection আছে কি না দেখে নিন। node\_modules, .env, secrets ও runtime database file commit করবেন না; নতুন database তৈরির setup অবশ্যই কাজ করতে হবে।

Repository public করুন অথবা reviewer-কে access দিন। Assessment submission form-এ repository link ও technical summary দিন। Form-এর বাকি required fields পূরণ করে submit করুন। যেটুকু করেছেন সেটুকুই লিখবেন; AI ব্যবহারের তথ্য গোপন করবেন না।

মনে রাখবেন: নিজের ভাষায় বোঝাতে পারবেন কেন SQLite, কীভাবে concurrent events সামলানো হয় এবং controller ACK না এলে কী হয়। এই assessment simulation-এর জন্য, বাস্তব কারখানায় deploy করার জন্য নয়।

