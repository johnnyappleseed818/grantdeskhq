export interface BlogSource { title: string; url: string; }
export interface BlogPost {
  slug: string;
  title: string;
  /** A search-oriented title may be more descriptive than the on-page H1. */
  seoTitle?: string;
  description: string;
  publishedAt: string;
  updatedAt?: string;
  readingMinutes: number;
  resourceCategory: "guide" | "checklist";
  sources: BlogSource[];
  sections: Array<{
    heading: string;
    paragraphs: string[];
    links?: Array<{ label: string; href: string }>;
    table?: { headers: string[]; rows: string[][]; caption?: string };
  }>;
}

export const WORKED_EXAMPLE_DOWNLOAD_BASE = "/resources/downloads/grant-report-example";
export const WORKED_EXAMPLE_FINANCIAL_TABLE = {
  caption: "Synthetic example — July 1–September 30, 2026; USD; variance = actual minus budget.",
  headers: ["Category", "Budget", "Actual", "Actual minus budget", "Percentage"],
  rows: [
    ["Personnel", "$36,000", "$32,400", "−$3,600", "−10%"],
    ["Participant support", "$12,000", "$13,800", "$1,800", "15%"],
    ["Travel", "$6,000", "$4,200", "−$1,800", "−30%"],
    ["Supplies", "$6,000", "$4,800", "−$1,200", "−20%"],
    ["Total", "$60,000", "$55,200", "−$4,800", "−8%"]
  ]
};

export const BLOG_POSTS: BlogPost[] = [
  {
    slug: "post-award-grant-reporting-checklist",
    title: "Which budget goes in a grant report?",
    seoTitle: "Which budget goes in a grant report? A post-award checklist",
    description: "Use the approved award budget for the reporting period, map actuals to its categories, and keep missing evidence visible before drafting a funder explanation.",
    publishedAt: "2026-08-16",
    updatedAt: "2026-11-22",
    readingMinutes: 7,
    resourceCategory: "checklist",
    sources: [
      { title: "Schumann Fund for New Jersey Report (official PDF form)", url: "https://schumannfund.org/wp-content/uploads/2025/05/Schumann-Fund-for-NJ-Report.pdf" },
      { title: "Schumann Fund for New Jersey application procedures and reporting requirements", url: "https://schumannfund.org/grantmaking/application-procedures/" },
      { title: "Uniform Administrative Requirements, Cost Principles, and Audit Requirements for Federal Awards (2 CFR Part 200)", url: "https://www.ecfr.gov/current/title-2/subtitle-A/chapter-II/part-200" }
    ],
    sections: [
      { heading: "Use the approved award budget—not the organization’s annual budget", paragraphs: [
        "The budget in a grant report is the approved budget for that award and reporting period, including an approved amendment if one exists. It is not automatically the organization-wide operating budget, a current internal forecast, or the proposal budget that preceded the signed award. Map actuals from the accounting records to the categories the funder approved, then retain the mapping and any exclusions for review.",
        "Schumann Fund for New Jersey provides a useful concrete example. Its report form asks a general-operating grantee to compare actual organizational revenue and expenditure with the approved organizational budget; a program/project grantee compares actual program/project revenue and expenditure with the approved program/project budget. The award letter and current form control for a particular Schumann grant; other funders may require a different basis."
      ]},
      { heading: "A balanced fictional example", paragraphs: [
        "This is a fictional example, not a customer result or a funder instruction. Neighborhood Learning Lab—Synthetic Example has a $60,000 approved program budget for April 1–June 30. Its fictional ledger is mapped to the award categories below. Actual minus approved is the variance convention.",
        "The totals balance: $32,000 + $16,000 + $8,000 + $4,000 = $60,000 in both columns. A balanced total does not remove the need to check category-level terms, amendments, and supporting records."
      ], table: {
        caption: "Fictional balanced-budget example — April 1–June 30; USD; variance = actual minus approved budget.",
        headers: ["Approved award category", "Approved period budget", "Actual mapped spend", "Variance"],
        rows: [
          ["Personnel", "$32,000", "$32,000", "$0"],
          ["Program materials", "$16,000", "$16,000", "$0"],
          ["Facility and technology", "$8,000", "$8,000", "$0"],
          ["Evaluation", "$4,000", "$4,000", "$0"],
          ["Total", "$60,000", "$60,000", "$0"]
        ]
      }},
      { heading: "Copy this comparison table before you start", paragraphs: [
        "Copy the table into the report workpaper and replace the example with the documents for the actual award. Leave a row open when a budget version, amendment, or mapping decision is not yet supported."
      ], table: {
        caption: "Copyable comparison table — use the governing award documents for the final decision.",
        headers: ["Document or number", "Use in the grant report?", "Why / review step"],
        rows: [
          ["Executed award budget for the report period", "Yes", "Primary comparison baseline."],
          ["Approved budget amendment or funder approval", "Yes", "Use only when it applies to the reporting period and category."],
          ["Ledger actuals mapped to award categories", "Yes", "Keep the mapping, exclusions, and reconciliation source."],
          ["Organization-wide annual operating budget", "Only if the award/form requests it", "Do not substitute it for a project budget."],
          ["Current internal forecast", "Usually no", "A planning tool is not automatically the approved reporting baseline."]
        ]
      }},
      { heading: "Check missing evidence before writing the funder explanation", paragraphs: [
        "Before writing a variance explanation, identify the approved budget version, the period ledger or accounting export, the account-to-award mapping, and the source for each material program claim. If a change needs funder approval, keep the approval request or response with the report packet. A ledger line alone is not independent proof of payment, allowability, or program performance.",
        "For the fictional example, a reviewer would still ask for the underlying GL detail, original financial support, the approved award or amendment, and the program record behind any narrative claim. Mark missing items as open instead of making a plausible explanation sound verified."
      ]},
      { heading: "Run a short review gate", paragraphs: [
        "Confirm the report period, budget basis, category mapping, variance calculations, narrative sources, required attachments, and authorized submitter against the actual award package. General federal guidance can organize the work, but the funder’s current agreement and instructions control.",
        "GrantDeskHQ can help your team organize one award’s agreement, approved budget, actuals, program update, and evidence into a reviewable first draft. The team remains responsible for review and submission."
      ]}
    ]
  },
  {
    slug: "budget-to-actual-grant-reporting-workflow",
    title: "Your grant is $4,800 under budget. Why does the report still need approval?",
    seoTitle: "Grant budget vs actual: worked example and free Excel template",
    description: "A $60,000 synthetic grant is under budget overall but 15% over in participant support. Download the Excel workbook, ledger, and reviewable report.",
    publishedAt: "2026-08-16",
    updatedAt: "2026-10-07",
    readingMinutes: 7,
    resourceCategory: "guide",
    sources: [
      { title: "Uniform Administrative Requirements, Cost Principles, and Audit Requirements for Federal Awards (2 CFR Part 200)", url: "https://www.ecfr.gov/current/title-2/subtitle-A/chapter-II/part-200" },
      { title: "U.S. Department of Health and Human Services grants policy resources", url: "https://www.hhs.gov/grants/grants/grants-policies-regulations/index.html" }
    ],
    sections: [
      { heading: "Synthetic source files for this worked example", paragraphs: [
        "This entire example is synthetic. Its organizations, numbers and grant terms are invented for demonstration. It is an authored example, not a customer result or a recorded product run."
      ], links: [
        { label: "Download the synthetic Excel workbook", href: `${WORKED_EXAMPLE_DOWNLOAD_BASE}/GrantDeskHQ-budget-vs-actual.xlsx` },
        { label: "Download the complete synthetic source packet", href: `${WORKED_EXAMPLE_DOWNLOAD_BASE}/GrantDeskHQ-synthetic-report-kit.zip` }
      ]},
      { heading: "The problem hiding in the total", paragraphs: [
        "The total looks comfortable: a $60,000 budget, $55,200 spent, and $4,800 left against budget. But one category is 15% over its limit. Under the fictional agreement in this example, that overspend needs documented approval—and the approval is missing.",
        "That is the detail a useful grant budget vs actual report should make hard to miss. The period is July 1–September 30, 2026, in USD, and the variance convention is actual minus budget.",
        "Participant support has spent $1.15 for every $1 budgeted. The unused personnel budget does not establish permission to move funds between categories. That permission depends on the agreement and approved changes."
      ], table: WORKED_EXAMPLE_FINANCIAL_TABLE},
      { heading: "Three ledger details change the answer", paragraphs: [
        "The downloadable GL contains 15 rows totaling $57,200. Only 13 rows belong in this report.",
        "SYN-T014 is a $1,200 October expense outside the reporting period. SYN-T015 is an $800 expense assigned to a different grant. SYN-T013 is a $200 supplies refund that must stay negative.",
        "After the exclusions, $57,200 − $1,200 − $800 = $55,200. Retaining excluded rows and their reasons lets a reviewer reproduce the reconciliation."
      ]},
      { heading: "Make the variance rule explicit", paragraphs: [
        "Dollar variance = actual spending − approved period budget. Percentage variance = dollar variance ÷ approved period budget.",
        "Participant support is $1,800, or 15%, over budget. Under these invented terms it needs an approval the packet does not contain. The example requires explanations at an absolute category variance of at least 10%. Personnel is exactly −10%, so it needs an explanation too. Where the budget is zero, mark percentage variance undefined. Real funders may use different rules."
      ]},
      { heading: "Write the note a reviewer needs", paragraphs: [
        "“Participant support was $13,800 against a $12,000 budget, an overspend of $1,800 (15%). The program lead reports higher participant transport assistance needs. The sample agreement requires documented approval at this level. No approval was supplied, so this remains an open item for the grants owner.”",
        "The calculation supplies the amount. The program update supplies the explanation. The evidence register supplies the approval status."
      ]},
      { heading: "Follow the source trail", paragraphs: [
        "Start with Budget vs Actual in the workbook. Inspect Inputs for the budget and dates, then Ledger for included and excluded transactions. The packet intentionally lacks original supporting records, the overspend approval and reviewer sign-offs. The draft flags those gaps."
      ], links: [
        { label: "See the completed quarterly report example", href: "/blog/grant-progress-report-workflow" }
      ]}
    ]
  }
  ,{
    slug: "turn-grant-agreement-into-reporting-plan",
    title: "How to turn a grant agreement into a practical reporting plan",
    description: "Convert award terms into a clear reporting plan that gives finance, grants, and program teams one source-linked way to prepare each deliverable.",
    publishedAt: "2026-08-16",
    readingMinutes: 7,
    resourceCategory: "guide",
    sources: [
      { title: "Uniform Administrative Requirements, Cost Principles, and Audit Requirements for Federal Awards (2 CFR Part 200)", url: "https://www.ecfr.gov/current/title-2/subtitle-A/chapter-II/part-200" },
      { title: "Grants.gov applicant resources", url: "https://www.grants.gov/applicants/applicant-resources" }
    ],
    sections: [
      { heading: "Start with the agreement, not a generic checklist", paragraphs: [
        "A useful reporting plan begins with the executed agreement, approved budget, amendments, award notices, and funder instructions. These documents define the reporting period, deliverables, deadlines, required metrics, submission method, and any approval or certification steps for one specific award. A general checklist can organize the work, but it cannot replace the terms that govern the grant.",
        "Read the documents as a set. Note each requirement in an obligation register with the exact source location, due date, owner, evidence needed, and current status. Keep a separate question when a requirement is unclear. That is safer than quietly converting an assumption into a task or a report claim. For federal awards, applicable regulations and agency instructions may add requirements, but the award documents remain the working reference for the team." ] },
      { heading: "Translate requirements into a shared workback plan", paragraphs: [
        "For every report, work backward from the external due date to establish internal checkpoints. Give finance time to close or validate the accounting period, program staff time to confirm metrics and qualitative updates, grants staff time to compare the draft against the agreement, and an authorized reviewer time to approve the final package. Record dependencies such as a pending program export, an amendment, a budget revision, or supporting correspondence.",
        "Use precise ownership rather than a shared label such as team. Finance should own the accounting export, category mapping, and numerical review. Program staff should own operational results and supporting records. Grants staff should own agreement interpretation, deliverable completeness, and submission instructions. A reviewer should be able to see what is source-backed, what is awaiting confirmation, and what decision still belongs to a human." ] },
      { heading: "Connect the budget, program update, and evidence trail", paragraphs: [
        "A reporting plan should name the inputs before the deadline is close. Link the approved budget version, ledger or accounting export, program metric source, prior report, and material evidence records to the relevant obligation. When the organization chart of accounts does not line up with a funder category, document the mapping and the basis for any allocation. Leave uncertain mappings open for review rather than forcing a total to fit.",
        "The same approach applies to narrative statements. A claim about activities, outcomes, or a variance needs a source that a reviewer can inspect. If evidence is missing, carry the gap forward as a visible follow-up item. This keeps a working draft useful without suggesting that incomplete information has been verified." ] },
      { heading: "Review the plan before the first deadline", paragraphs: [
        "Run a short readiness review after setup and again before each reporting cycle. Check that the period dates, required questions, attachments, metrics, accounting categories, and approval path still reflect the current agreement. Amendments and funder communications can change what is required, so preserve them with the plan instead of relying on memory or an old spreadsheet.",
        "GrantDeskHQ helps teams organize their agreement, accounting data, program updates, and supporting evidence into a reviewable post-award workflow. The team remains responsible for review and submission. When you are ready, try one award through the Free First Award flow and see which reporting inputs become easier to assemble." ] }
    ]
  },
  {
    slug: "grant-progress-report-workflow",
    title: "A completed quarterly grant report—with the missing approval still visible",
    seoTitle: "Quarterly grant report example: filled draft and source files",
    description: "See a completed synthetic grant-report draft with budget variances, program results, source files, and explicit missing approvals.",
    publishedAt: "2026-08-16",
    updatedAt: "2026-10-07",
    readingMinutes: 7,
    resourceCategory: "guide",
    sources: [
      { title: "Uniform Administrative Requirements, Cost Principles, and Audit Requirements for Federal Awards (2 CFR Part 200)", url: "https://www.ecfr.gov/current/title-2/subtitle-A/chapter-II/part-200" },
      { title: "U.S. Department of Health and Human Services grants policy resources", url: "https://www.hhs.gov/grants/grants/grants-policies-regulations/index.html" }
    ],
    sections: [
      { heading: "Synthetic source files for this filled draft", paragraphs: [
        "All names, figures, events and terms are synthetic. This is an authored teaching example, not a customer case study or recorded product output."
      ], links: [
        { label: "Download the filled synthetic report packet", href: `${WORKED_EXAMPLE_DOWNLOAD_BASE}/GrantDeskHQ-synthetic-report-kit.zip` },
        { label: "Download the copyable program-update handoff template", href: `${WORKED_EXAMPLE_DOWNLOAD_BASE}/program-update-handoff-template.md` }
      ]},
      { heading: "Start with a result that can be checked", paragraphs: [
        "Organization: Harbor Path Community Services — Synthetic Example. Grant: SYN-2026-001. Period: July 1–September 30, 2026. Status: Draft for review; approval and evidence gaps remain.",
        "The program recorded 108 unique participants against a target of 120, achieving 90% of target. A participant is counted once after attending at least one skills workshop during the period. The sample summary uses nonoverlapping synthetic ID ranges. Underlying participant-level records were not supplied and remain required for review. No verified employment outcomes were supplied, so this report makes no employment outcome claim.",
        "A useful paragraph gives the number, denominator, definition and source limitation. Real monthly counts must account for repeat participants."
      ]},
      { heading: "Put the financial result beside the program result", paragraphs: [
        "The two excluded transactions and negative refund remain visible in the ledger. The detailed calculation is available in the budget-versus-actual worked example."
      ], table: WORKED_EXAMPLE_FINANCIAL_TABLE, links: [
        { label: "See the budget-versus-actual calculation", href: "/blog/budget-to-actual-grant-reporting-workflow" }
      ]},
      { heading: "Explain changes without inventing approval", paragraphs: [
        "The fictional program lead reports a staffing gap, postponed workshops, fewer staff visits, higher transport-assistance needs and deferred supplies purchases. These explanations still need review against supporting records.",
        "Participant support is 15% over budget. The fictional agreement requires documented approval above 10%. No approval was provided."
      ]},
      { heading: "Give unfinished work an owner", paragraphs: [
        "The draft identifies four open items: overspend approval for the grants owner; original financial support for the finance reviewer; participant count support and deduplication for the program reviewer; and final finance and program review sign-offs.",
        "The downloadable report leaves the submitter unassigned and its submission date marked Not submitted. A completed narrative does not establish submission readiness."
      ]},
      { heading: "Make the handoff specific", paragraphs: [
        "Finance supplies the approved budget, period GL, mapping and reviewed calculations. Program staff supply the metric definition, result, source, explanation and proposed next action. The grants owner checks the package against the funder’s dates, form and approval requirements.",
        "Missing information stays missing; it does not become a plausible story."
      ], links: [
        { label: "Open the program-update handoff template", href: `${WORKED_EXAMPLE_DOWNLOAD_BASE}/program-update-handoff-template.md` }
      ]},
      { heading: "Inspect the complete example", paragraphs: [
        "Start with reviewable-quarterly-report.md. Follow its links to the source files. The evidence register distinguishes included summaries from missing primary records. The workbook recalculates the financial example."
      ], links: [
        { label: "Read the reviewable quarterly report", href: `${WORKED_EXAMPLE_DOWNLOAD_BASE}/reviewable-quarterly-report.md` }
      ]}
    ]
  },
  {
    slug: "grant-closeout-checklist",
    title: "30-day grant project closeout: reconcile the ledger before the final report",
    seoTitle: "30-day grant project closeout checklist: ledger reconciliation worksheet",
    description: "A practical 30-day closeout guide with a fictional ledger reconciliation, a reusable worksheet, and the evidence to gather before the final report.",
    publishedAt: "2026-08-16",
    updatedAt: "2026-11-23",
    readingMinutes: 8,
    resourceCategory: "checklist",
    sources: [
      { title: "Uniform Administrative Requirements, Cost Principles, and Audit Requirements for Federal Awards (2 CFR Part 200)", url: "https://www.ecfr.gov/current/title-2/subtitle-A/chapter-II/part-200" },
      { title: "Grants.gov applicant resources", url: "https://www.grants.gov/applicants/applicant-resources" }
    ],
    sections: [
      { heading: "Start 30 days before the project close", paragraphs: [
        "Use the award agreement, approved budget, amendments, and funder instructions as the controlling record. They establish the report period, required questions, attachments, approval conditions, submission method, and due date. A 30-day plan is a workback tool—not a substitute for those terms.",
        "Thirty days out, assign finance the accounting export and category mapping; program staff the activity and outcome sources; and grants staff the agreement check and submission requirements. Fifteen days out, reconcile the ledger and log questions. Five days out, review the narrative, attachments, approvals, and authorized submitter. Keep an owner and source beside every unresolved item rather than treating a finished-looking draft as complete." ] },
      { heading: "Worked ledger reconciliation — fictional example", paragraphs: [
        "This example is fictional and uses invented figures. Harbor Street Arts—Synthetic Example has a $40,000 approved project budget for April 1–June 30. Its raw ledger totals $35,500. One $2,500 July transaction is outside the reporting period, so included actuals are $33,000. The $1,000 supplies refund remains negative; removing it would overstate spending.",
        "The reconciliation answers which entries belong in the period. It does not decide whether an expense is allowable, whether funds may move between categories, or whether a variance needs funder approval. Those decisions depend on the actual award terms and supporting records." ], table: {
        caption: "Fictional reconciliation — raw ledger $35,500; exclude $2,500 dated after June 30; included actuals $33,000.",
        headers: ["Approved category", "Approved budget", "Included actuals", "Actual minus budget", "Reconciliation note"],
        rows: [
          ["Personnel", "$20,000", "$18,000", "−$2,000", "Two in-period payroll allocations."],
          ["Program delivery", "$10,000", "$9,000", "−$1,000", "In-period vendor cost; $2,500 July charge excluded."],
          ["Supplies", "$10,000", "$6,000", "−$4,000", "Includes a $1,000 in-period refund as a negative entry."],
          ["Total", "$40,000", "$33,000", "−$7,000", "Keep exclusions and their reasons with the workpaper."]
        ]
      }},
      { heading: "Use a reusable closeout worksheet", paragraphs: [
        "Use one row for each reporting requirement, ledger exclusion, unresolved variance, attachment, or sign-off. Record the source document, period, owner, reviewer, and next action. Keep a missing document as Missing; do not replace it with zero or an unsupported explanation.",
        "The worksheet is a blank starting point. Replace every fictional example with the award’s approved documents and retain the original exports and mapping used for review." ], links: [
        { label: "Download the reusable closeout worksheet (CSV)", href: "/resources/downloads/grant-closeout-worksheet.csv" },
        { label: "See the synthetic budget-versus-actual source packet", href: `${WORKED_EXAMPLE_DOWNLOAD_BASE}/GrantDeskHQ-synthetic-report-kit.zip` }
      ]},
      { heading: "Build the evidence packet before writing the final explanation", paragraphs: [
        "Collect the executed agreement, amendments, approved budget version, period GL or accounting export, category mapping, original financial support, program records, approvals, required attachments, and submission confirmation. Link each material number or claim to its source. A ledger line is not independent proof of payment, allowability, or a program result.",
        "When a variance needs explanation, first preserve the calculation. Then identify the factual program or finance source that explains the change and any agreement clause or correspondence that governs it. If support or approval is missing, leave it as an open item for the responsible owner." ] },
      { heading: "Run the final human review", paragraphs: [
        "Before submission, compare the package with the current award terms: report period, budget basis, category mapping, narrative questions, metrics, attachments, signatures, certifications, portal instructions, and due date. Record who reviewed it and what remains open. This makes a later review possible without implying that a generated draft was approved or submitted.",
        "GrantDeskHQ helps teams organize one award’s agreement, budget, actuals, program update, and evidence into a reviewable draft. It does not submit, certify, or approve a report. Use the Free First Award flow to test the workflow with one award while your team keeps final review and submission control." ] }
    ]
  },
  {
    slug: "post-award-grant-management-software",
    title: "What to look for in post-award grant management software",
    description: "A buyer guide for nonprofit teams that need to turn award terms, accounting data, program updates, and evidence into a reliable reporting workflow after funding is received.",
    publishedAt: "2026-08-16",
    readingMinutes: 7,
    resourceCategory: "guide",
    sources: [
      { title: "Uniform Administrative Requirements, Cost Principles, and Audit Requirements for Federal Awards (2 CFR Part 200)", url: "https://www.ecfr.gov/current/title-2/subtitle-A/chapter-II/part-200" },
      { title: "U.S. Department of Health and Human Services grants policy resources", url: "https://www.hhs.gov/grants/grants/grants-policies-regulations/index.html" }
    ],
    sections: [
      { heading: "Begin with the post-award job to be done", paragraphs: [
        "Grant software covers many different jobs. Some tools focus on grant discovery, prospect research, proposal development, or a broad grants pipeline. A post-award reporting workflow begins after funding is received: understand the agreement, identify obligations, plan reporting work, bring together financial and program inputs, connect evidence, prepare a draft, review it, and complete closeout.",
        "A useful buying process starts by naming the work that currently creates repetitive effort. It may be translating an award agreement into deadlines, mapping a ledger export to a funder budget, gathering program results from several teams, locating support for a narrative claim, or reviewing a report before submission. Do not choose a product based solely on a feature list; test whether it makes that specific handoff more traceable." ] },
      { heading: "Evaluate the evidence and review model", paragraphs: [
        "For reporting work, the critical question is not whether a tool can generate text. Ask whether a reviewer can see the source behind a requirement, number, narrative statement, or open issue. The workflow should keep uncertainty visible, preserve the original inputs, and make it clear when a person must decide. A system that hides unresolved mapping or missing support may create a polished document that is harder to trust.",
        "Look for practical controls: agreement requirements linked to source locations, versioned budgets, traceable financial mappings, visible evidence gaps, role-based review, and a record of submitted output. Ask how the tool handles amendments, changed reporting periods, and an accounting category that does not neatly map to a funder category." ] },
      { heading: "Keep the accounting system as the financial source of truth", paragraphs: [
        "A post-award workflow should make financial reporting easier without asking a nonprofit to replace its accounting system. The accounting records remain the source for posted activity. The reporting layer should help organize a grant-level view, document mappings and explanations, and prepare material for review against the approved budget and award terms.",
        "During an evaluation, use one real award and a safe copy of the associated inputs. Measure the time needed to set up requirements, assemble the first reporting draft, trace a budget-to-actual total, and resolve a missing evidence question. This is more useful than a generic demonstration because it shows whether the product fits the organization workflow and review standards." ] },
      { heading: "Choose a focused workflow when reporting is the urgent need", paragraphs: [
        "A broad platform can be appropriate for organizations that need discovery, applications, portfolio management, and post-award administration in one system. A focused post-award workflow can be a better fit when the immediate need is to prepare accurate, source-linked funder reporting without adding a larger grant-discovery or proposal stack. The right choice depends on the work, team, existing systems, and award complexity.",
        "GrantDeskHQ is designed for the post-award reporting workflow: it turns the agreement, accounting data, program updates, and supporting evidence into a reviewable funder-report draft. It keeps the nonprofit team in control of review and submission. Try one award through the Free First Award flow to evaluate the workflow against your own reporting requirements." ] }
    ]
  }
  ,{
    slug: "funder-report-supporting-evidence-checklist",
    title: "What documents do you need for a funder report? A practical evidence checklist",
    description: "A practical checklist for organizing the agreement, financial support, program records, and review trail behind a funder report.",
    publishedAt: "2026-08-30",
    readingMinutes: 6,
    resourceCategory: "checklist",
    sources: [
      { title: "Uniform Administrative Requirements, Cost Principles, and Audit Requirements for Federal Awards (2 CFR Part 200)", url: "https://www.ecfr.gov/current/title-2/subtitle-A/chapter-II/part-200" },
      { title: "Grants.gov applicant resources", url: "https://www.grants.gov/applicants/applicant-resources" }
    ],
    sections: [
      { heading: "Start with the controlling reporting requirements", paragraphs: [
        "Begin with the executed award agreement, amendments, approved budget, reporting instructions, and funder template or portal questions. Those materials, not a generic checklist, define the reporting period, required schedules, narrative questions, certifications, attachments, and deadline for the award.",
        "Create a short requirement register with the deliverable, due date, accountable owner, source document, reviewer, and unresolved question. If a requirement is unclear, retain it as an open item for the award owner instead of treating an assumption as a reporting fact."
      ] },
      { heading: "Keep financial support traceable", paragraphs: [
        "Use the accounting export covering the reporting period and map it to the approved grant budget. Preserve the ledger detail, category mapping, calculation, allocation method, and source for each material total. A reviewer should be able to follow a reported figure back to its accounting support without recreating the work from memory.",
        "For a material budget-to-actual variance, keep the confirmed amount separate from the operational explanation and any approval question. The award terms determine whether a variance, amendment, or prior approval needs additional action; a polished sentence is not evidence of approval."
      ] },
      { heading: "Collect program and supporting evidence as work happens", paragraphs: [
        "Program narratives need dated support appropriate to the award: activity logs, attendance exports, deliverables, case-management summaries, evaluation records, or other source material. Keep invoices, payroll support, contracts, correspondence, and approvals with the financial or narrative claim they support.",
        "Do not hide a missing document. A useful draft makes the source-backed statements and the remaining evidence gaps visible, assigns a next owner, and gives the organization time to resolve the gap before final review."
      ] },
      { heading: "Run a human review before submission", paragraphs: [
        "Before submission, compare the completed package with the current award terms: reporting dates, financial categories, metric definitions, required attachments, certifications, amendment conditions, and portal instructions. The person responsible for the award should make the final review and submission decision.",
        "GrantDeskHQ helps teams bring the agreement, accounting data, program updates, and supporting evidence into a source-linked report draft for review. Try the workflow with one real award through the Free First Award flow; your team keeps final review and submission control."
      ] }
    ]
  }
];

export function findBlogPost(slug: string | undefined) { return BLOG_POSTS.find((post) => post.slug === slug); }
export function blogWordCount(post: BlogPost) { return post.sections.flatMap((section) => section.paragraphs).join(" ").trim().split(/\s+/).filter(Boolean).length; }
