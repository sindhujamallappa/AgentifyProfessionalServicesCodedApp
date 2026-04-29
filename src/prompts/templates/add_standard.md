# UiPath Agentic Design Document (ADD) Template v2.1

ADD:
Table of Contents
1.ADD Version Control2
1.1Document Version History3
1.2Change Log Tracker3
2.Process/Agentic Design Document Sign-Off4
3.Introduction4
3.1Purpose of the Document4
3.2Key Roles & Contacts4
3.3Objectives5
3.4Minimum Prerequisites for Automation5
4.Process Overview and Business Case6
5.As-Is Process Description9
5.1Applications Used in the Process9
5.2As-Is Process Map9
5.3Keystrokes Steps AS-IS10
6.To-Be Process Description11
6.1Process Overview TO BE12
6.2To Be Functional process map12
6.3Business requirements13
6.3.1Functional requirements13
6.3.2Non-Functional requirements15
6.3.3Solution Input and Output Integration and contexts16
7.IxP Taxonomy17
8.Out of Scope for automation18
9.Exception Handling and Escalation Procedures18
9.1Known Business Exceptions18
9.2Known Application / Technical exceptions20
9.3Unknown exceptions20
10.UAT Acceptance Criteria20
10.1UAT Scope20
10.2UAT Success Matrix21
10.3Continuous Improvement & Prompt Maintenance21
11.Reporting Requirements22
12.Risk Mitigation plan and Change Management Considerations23
13.Abbreviations25
13.1Abbreviations25

## ADD Version Control

### Document Version History
Version
Description
Status
Created/Changed By
Approved By
Created/Changed Date
0.1
Initial Draft version
Draft
Femi Otu
19 July 2022
1.0
First version ready
WIP
19 July 2022
1.1
Updated based on Business feedback
In Review
19 July 2022
19 July 2022

## Process/Agentic Design Document Sign-Off
The process and automation design described in this ADD must be reviewed and approved by the listed stakeholders before development. Sign‑off confirms that process steps, data usage, and agent behavior are accurate and acceptable to the business
After the final ADD draft readout only 1-2 minor changes are allowed inside the ADD & once the Final Version of ADD is released for Sign Off, then it is recommended to be reviewed/Signed-off by Process Owner/SME in X-Y Business Days.
Following ADD sign off, any changes to the process described within this document will be subject to Change Control Process. Any change in requirements after the Sign Off would be assessed on the urgency, impact assessment and go through approval framework defined in the Automation program before development.

## Introduction

### Purpose of the Document
The Agentic Design Document outlines the “Process Name” chosen for automation using Agentic and/or Robotic Process Automation (RPA) technology.
The document describes the sequence of steps performed as part of the “Process Name”, the conditions and rules of the process prior to automation and how they are envisioned to work after automating it, partly or entirely. This specifications document serves as a base for developers, providing them with the details required for applying robotic automation to the selected business process.

### Key Roles & Contacts
This specifications document includes concise and complete requirements of the business process, and it is built by the Business Analyst based on the inputs provided by the process Subject Matter Expert (SME) / Process Owner.
The Process Owner is expected to review it and provide signoff for accuracy and completion of the process steps, context, impact and exception handling.
Role
Name & ID
Department
Notes
Process Reviewer
ABC
Affiliates Finance Accounting
Process SME
ABC@ZYZ.com
Controller Affiliates Div
Process Owner
ABC
Affiliates Finance Accounting
IT POC
ABC@ZYZ.com
Business Analyst
Controller Affiliates Div
Automation IT
Solution Architect
ABC
UiPath PS Team
Developer
ABC@ZYZ.com
UiPath PS Team
Champion
ABC
UiPath PS Team
Project Manager
ABC@ZYZ.com
CLIENTNAME Fiscal Admin (Automation CoE)

### Objectives
The “Process Name” process that has been selected for automation is part of the larger Automation project conducted within “Department/Division” (Example: Controller Affiliates Division for Cash Reconciliation).
The business objectives and benefits expected by the Business Process Owner after automation of the selected business process are:   <Sharing some tabular pointer eg. here which shouldn’t be used as it is, these would guide BA to define the goals clearly, use bullet pointers if tabular objectives not possible>
#
Business KPI
AS-IS Baseline
TO BE Target
Measurement Method
Notes/Assumptions
1
Manual effort in invoice validation
~70% manual handling
≤30% manual handling
% transactions requiring human touch
SMEs retain complex / judgment cases
2
End-to-end turnaround time (Invoice to Posting)
2–3 business days
<1 business day
Avg. cycle time per transaction
Depends on upstream data readiness
3
Straight-through processing (STP) rate
~40% STP
≥75% STP
% cases completed without human intervention
Exceptions routed to SME
4
Average Handling Time (AHT) per validation
~10 minutes
≤6 minutes (−40%)
AHT from bot + agent logs
Varies by invoice complexity
5
Execution frequency
Fortnightly
Daily
Job / agent execution schedule
Requires stable daily inputs
6
Peak period handling capacity
Month-end spikes (manual backlog)
No backlog during peak
Queue depth & backlog aging
Peak = month-end / quarter-end
7
Seasonality impact
Q4 volumes ~30–40% higher
Stable performance across seasons
Volume vs SLA trend analysis
Scale assumptions must be validated
8
SLA adherence
~85–90% within SLA
≥98% within SLA
% transactions meeting SLA
SLA defined with business
9
Error / exception rate
25–30% exceptions
≤10% exceptions
Exception rate per transaction
Includes data & rule errors
10
Agent escalation rate
N/A (manual process)
≤20% escalations
% agent handoffs to human
Indicates agent confidence
11
Automation coverage
~60% scenarios automated
≥90% eligible scenarios
% cases automated vs excluded
Red-flag cases explicitly excluded
Note: Define the Customer custom success criteria with clear definition, baseline, goal value, and get that assessed with SA or Dev before taking sign off.

### Minimum Prerequisites for Automation
Below are the minimum prerequisites for the automation of this process:
#
Category
Description/Assumption
Owner
1
Access for Developer on System
Dev team access to all in-scope systems (UI, APIs, whitelisting, versions consistent across Dev/Test/Prod).
Customer IT
2
AI Security Approval
Approval obtained for AI usage (data protection, model governance, ethical AI, logging/retention, prompt/data handling, purging). Confirm allowed tools/platforms for Dev/Test/Prod
IT/Security Team
3
ADD Approvals
Process Owner/SME/BA sign-offs completed for AS-IS accuracy, TO-BE scope, exception handling approach, and acceptance criteria.
BA
4
Test Data
Representative test data + sample documents available in Dev/Test (including edge cases/exceptions), with masking/anonymization rules agreed if needed.
SME
5
Environment & Application
Availability of test data in Dev/Test environment
IT
6
Templates
If there are some standards/templates to be followed in the project, usecase, alerts, those shall be given to BA by SME
SME
7
Potential Change
Discuss with CoE or change management team for any process steps, application changes/sunset
Process Owner

## Process Overview and Business Case
Metrics need to be updated post-automation, if there are any changes.
#
Item
Description/Metrics
Description/Metrics
(TO-BE)
Process Details
1
Process Name
Same-Automated
2
Area
Same
3
Department
Same
4
Process short description
<High level overview, Activities, Outcome, Business Objective, Stakeholder, Time>
Same
5
Dependencies: Upstream
6
Dependencies: Downstream
7
Project Folder/Link
Add the location where samples, ADD, recording and other artefacts are stored
Value Assessment
8
Pain points and/or identified opportunities
9
Automation Potential %
Discuss with SA to identify how much can be straight through automation processing
10
Potential Time Save (Annually)
11
Potential Value Gain Annually (Currency)
<Annual Hour save * Hourly wage>
12
Customer Experience (High/Med/Low) & Explanation
Idea impacts direct services to customer
Customer: improves the quality/reliability/consistency/accuracy/satisfaction of service, reduces service TAT
i.e., for Customer exp:  timely delivery of orders, Quality of Service
13
Team Member Experience (High/Med/Low) & Explanation
Idea relieves the burden of working on odd times/days for report generation, execution, reconciliation
Reduces the possibility of human error and thus lowers the escalations
Clears backlog, gives capacity to focus on more valuable work
E.g.: Nurses who work on the hospital floor register patients for mandatory education manually which takes away from clinician time.
14
Risk/Compliance (High/Med/Low) & Explanation
Idea relieves the burden of working on odd times/days for report generation, execution, and reconciliation.
Reduces the possibility of human error and thus lowers the escalations
Clears backlog, gives capacity to focus on more valuable work
E.g.: Nurses who work on the hospital floor register patients for mandatory education manually which takes away from clinician time.
15
Strategic (High/Med/Low) & Explanation
Scope of scalability/replicability/reusability across other business units or volume in future
Directly impacts the business operations of Sr. Leadership level execs
Impacts the strategic goals of Departments/Organization
i.e., On time delivery in Mfg., Patient QoS in Healthcare
E.g., Shorten operational time in revenue lifecycle, which contributes to faster revenue earnings
16
Agentic RPA Capabilities/Components Used
Agents, Core RPA, IDX, DU, OCR, Chatbot, LLM etc.
Refer this Definition Document, for the impact ratings
Note: Use “N/A” for the items that do not apply for specific business process.

## As-Is Process Description
This chapter highlights the AS-IS design of the business process before improvement or automation.

### Applications Used in the Process
Below is the list of applications used in the process and the technical details and requirements for accessing these applications.
#
Application name, Language & version
Description (Read/Write)
Thin/Thick Client
Environment, Access Method and POC
Used in
AS-IS
Used in
TO-BE
1
PeopleSoft ver X ES
For Financial Record management
Thin
Through Web Browser
Yes
Yes
2
MS Excel
For data manipulation & comparison
Thick
Yes
No
3
Browser Chrome ver X EN
To login into PS
Thick
No
Yes
4
Shared Folder
For File storage
Thick
File System
No
No
5
SMTP
For TO BE email alerts
Thick
Email Exchange server
Yes
Yes
Thin client: uses a remote computer for processing an application
Thick client: Apps that locally run the applications (eg. .exe, .msi, .xml, xlsx)
If test data or sandbox environment, application not present for dev, test, then please highlight that in this section
Refer the Application Access Tracker for managing the access if the scope is more than 2-3 processes.

### As-Is Process Map
This chapter depicts the As-Is business process at a High Level to be on the same page with SMEs & also enable developers to have a high-level understanding of the current process. Lucid Sample Process Map Template
Use Swim lanes (to show System or Functional Boundaries), Legends, Clear Start/End, Loops, alternate, Exception Path
*<Above diagram is not related to actual process, it is only for illustration purpose, colors, icons, logos are not prescriptive>

### Keystrokes Steps AS-IS
This is a sample keystroke level section
Step
Ref.
Process Step
Input/Output
Description
Input Preparation or Upstream
1
User opens XXX Portal in YYY Browser
Screenshot with Annotation
2
Enter Credentials
Download Report Dump from XXXX Portal
3
Data Manipulation Steps
Output
4
Generate Report & place in the Shared Drive location XXCYYY
<Note:
Handoff between human-bot or agents should be called out
If the process steps are lengthy, then BAs can embed or referene the excel sheet here instead of making this PDD lenghthy>

## To-Be Process Description
This chapter highlights the high level TO BE Summary

### Process Overview TO BE
Defining high level the TO-BE process in 5-8 points by mentioning major items, using natural language for non-technical parties.
The TO BE process will be running on 3rd Business Day of the month at 10 PM ET & can be re-run (manually) in case of exceptions.
Send a notification to the Business SME when the process starts.
And Bot would perform the validations (Validation not required on SubStep XX) and Matching activity as shown in the Process Map
Agent will leverage internal policy documents to determine claim qualifications, and will escalate for user review when unsure
Agent will search public domains for relevant and comparable services, and summarize findings to the user via a Slack chatbot Interface
System/Business Exceptions would be raised as shown in the process map and Exception Handling Section
Bot won’t be doing credit card comparison of Dept 1and Dept2 files; it would only refer the Excel Statement as shown in process map.
Instead of PDF, bot would use Excel transaction summary file,
The schedule run time and the exception email alert recipient can be altered any time by the SME by raising a request, details to be shared in handover document after UAT.
Note for Developers: XYZABC (if any)

### To Be Functional process map
<BA to discuss the process with SA or Developer and draw high level Tentative TO BE process map and showcase UiPath components, Handoffs (Bot Tasks vs Human Tasks), Upstream, downstream, Bot Type, System/Functional Boundaries in swimlanes. Real TO BE solution, system/user Prompts would be there in SDD>

### Business requirements
The requirements will be used for the system/user prompts: (what business wants the automation and/or Agents to do)

#### Functional requirements
<Requirement 1>
<Requirement 2>
<Requirement 3>
Example Functional Requirements:
User Interface
Current: UiPath Apps interface for file upload
New Scope: Conversational agent interface for dynamic interaction
Enable to user to input query in natural language
Input Processing
Automatically retrieve and process meeting transcripts or recordings from Zoom and Microsoft Teams (when possible)
Process uploaded meeting transcripts in VTT/TXT formats
Process pre-walkthrough materials (SOPs, sample reports, past documentation)
Process standardized question set responses (SA notes, questionnaire, and more)
Support for multiple call transcripts
Support manual upload of transcripts if automatic retrieval is not possible
Future Scope:
Support manual upload of various types of Video Files (MP4, VTT, Text, Word…etc). Videos can be large and take longer processing times
Process both real-time and historical meeting data
Classification (Agent)
Analyze transcript or uploaded data to extract key information:
Data input sources (emails, messages, applications, documents)
Document complexity (tables, graphs, narrative-only)
Process complexity and scale
Integration requirements
Data volume and exception handling needs
Security, Compliance, Regulatory considerations
Mission criticality indicators
Determine appropriate UiPath technologies by using the following resources:
Public UiPath capabilities descriptions and documentation to stay updated with evolving products
Internally developed Decision Tree guide document (See Context and Appendix for more details)
IXP
Agents vs Maestro
RPA vs Agents
Testing
TBD
For each recommended technology, provide:
Rationale for selection
Potential limitations or challenges
Alternative options if applicable
Identify potential limitations or roadblocks
Identify and highlight unanswered questions and ambiguities
Ensure recommendations align with current UiPath capabilities and best practices
Estimation Generation (Agent)
Calculate estimated project duration based on:
Complexity of requirements
Number of process steps
Number of integrations
Data volume and complexity
Exception handling requires
TBD
Selected technologies
Historical data from similar projects
Regulatory/compliance factors
Break down effort estimates by phase:
Design
Model Training (If applicable)
Development
Testing
Deployment
Account for staffing model adjustments based on Geo-Location factors. Note: Projects with hybrid resources (US and offshore) can take longer:
Geo-Local: Standard Estimation
Geo-Hybrid: Add 20% to work effort
Geo-Fully Offshore: Add 35% to work effort and extend timeline by 15-20%.
Complete the following appropriate template(s) from the generated scope/assumptions
General Scoping Template (To Be Provided/Identified)
RPA Estimation Template
DU Estimation Template
CM Estimation Template
Agents Estimation Template
Maestro Estimation Template
More capabilities estimation templates to be added as we expand capabilities scope
Provide confidence levels for estimates based on clarity of requirements
Human-in-the-Loop
Ability to refine estimates based on additional information or feedback from user on:
Technology selection
Complexity
Staffing model
Support modification of generated outputs
Prompt user with follow-up questions to better provide estimates

#### Non-Functional requirements
Sharing some of the NFR eg.s below, BA would have to check whichever section is applicable and fill that.
Performance:
<Req>
Examples:
How many maximum requests (API calls) would be coming in a day to plan the infrastructure and load capacity check.
Process transcripts and generate estimates within 5-10 minutes
Handle transcripts of varying lengths (up to 2 hours of conversation)
Scheduling, restricted days and SLAs:
Schedule:
Seasonality: <eg. Tax season or year-end sales, new registration in year beginning etc>
Restricted days:
SLAs:
Security:
<Req>
Examples:
Ensure compliance with the company data protection and access control policies
7216 Tax code, PII or PHI data handling on Bot machines and hosting related discussion. What to store for audit history in logs without compromising the data sensitivity.
Secure handling of potentially sensitive meeting content
Proper authentication for accessing meeting platforms
Scalability:
<Req>
Examples:
Design the system to handle potential increases in incident volume and user base
Support for concurrent processing of multiple meeting transcripts
Ability to handle increasing volumes as adoption grows
Reliability:
<Req>
Examples:
Maintain high availability during customer service hours
Consistent extraction quality across different meeting formats and topics
Graceful handling of poor-quality audio/transcripts
Appropriate error messaging when processing fails
Usability:
<Req>
Examples:
Provide clear, concise, and actionable insights to technical owners
Intuitive interface for User review and editing
Clear presentation of extracted action items and decisions
Minimal training required for adoption

#### Solution Input and Output Integration and contexts
Below are the inputs and outputs and all relevant context or “sample/helper/files/templates” that need to be considered for related process steps:
#
Source/App/System/Dept
Input / Output / Context
Description, Location, Sample, Data Sensitivity
ABC system, X Dept
Input
The ABC System and Dept1 Input files would be present at this location
Location: ABC
XYZ App, Y Team
Output
Save the Monthly JE Output Tracker for reference purposes at the same location
Location: XXX
File Format: HTML, Text, Word, CSV, HTML
No Change in yearly Template, if there is change SME to inform CLIENTNAME RPA CoE
Historical Estimates
Context
Repository of past project estimates, including actual vs. estimated time, resource allocation, and project complexity factors.
Note: Suggested to use past completed scoping documents, complexity/estimates.

## IxP Taxonomy
Only if applicable
#
Field Name
Mandatory/Optional
Description/Location/Sample/Data Sensitivity
Invoice number
Mandatory
Unique identifier of the invoice
Total Amount
Mandatory
Line-Item Description
Optional

## Out of Scope for automation
<Sample data here for illustration purpose only, clearly call out the Out of scope part clearly with the reason>
#
Description
Category
Remarks/Reading Criteria
Reading the Dept1 Input Files
Input File
Handling the govt grants
Business Exceptions
Bot wouldn’t have the exact description for the Grant transaction Summary in Statement
Mismatch in $ value during reconciliation (Merchant)
Business Exception
Step 13 in Keystroke Document
PS(PeopleSoft) JE Entry
Output
For the matched transactions only bot would be able to create the JE in PS
System exceptions on PS application
System Exceptions
Dept IT to fix the PS Application Issue and coordinate with SME.
SME would re-run the Bot
Pre Tax Data Comparison
Matching Activity
As per ver .32 CR, it is out of scope

## Exception Handling and Escalation Procedures
This section captures the comprehensive list of all exceptions, warnings or notifications with the action or workaround to be taken for each exception by the robot/Agent

### Known Business Exceptions
The Section explains any known business exceptions met in practice before and captured during the process evaluation.
All the Email Alerts are explained in this format.
Below are just sample exception, BA has to update the table as per the given process in scope
#
Description
Category
Remarks/Reading Criteria
Rule/Decision Output
Low-confidence decision: agent confidence < 0.75 for classification/decision/routing. Action: stop; escalate to SME for confirmation; do not proceed.
Subject: <Process>_LowConfidenceDecision_<DateTime> Body: Decision attempted + confidence score + evidence extracted + what’s missing + recommended next step + run/log ref
Policy/SOP Reference
Not grounded: agent cannot cite supporting text from approved sources (SOP/policy/input fields). Action: withhold output; escalate for source clarification.
Subject: <Process>_NotGroundedOutput_<DateTime> Body: Output withheld; missing source evidence; required doc/section + run/log ref
Data Validation
Missing mandatory business fields (e.g., Invoice ID, Cost Center, Customer ID).
Action: route to requester/SME to correct data; mark as blocked.
Subject: <Process>_MissingRequiredField_<DateTime> Body: Record reference + missing field(s) + expected format + where to update
Rule Conflict
Conflicting rules detected (two rules apply with different outcomes).
Action: stop; request SME decision on precedence; document rule hierarchy.
Subject: <Process>_RuleConflict_<DateTime> Body: Rule A vs Rule B + evidence + impacted cases + decision needed
Red-Flag / Judgment Case
Red-flag criteria met (requires judgment or risk review).
Action: stop STP; route to SME; mark as “human required.”
Subject: <Process>_RedFlagHumanReview_<DateTime> Body: Why red-flagged + evidence + recommended handling + record reference
Confidence Threshold Policy
Confidence gating: If ≥0.85 and grounded, proceed. If 0.75–0.85, proceed but flag for review. If <0.75 or not grounded, escalate.
Subject: <Process>_ConfidenceGatingApplied_<DateTime> Body: Confidence score + grounding sources used + action taken (proceed/flag/escalate)
Hallucination Risk (Ungrounded Output)
Hallucination prevention: If output is not supported by approved sources/inputs (no evidence), treat as hallucination risk. Action: block output, do not proceed, escalate to SME with evidence request.
Subject: <Process>_HallucinationRisk_<DateTime>
Body: Output withheld + what was asked + what evidence was missing + required source/field + run id

### Known Application / Technical exceptions
The table below reflects any known application / technical exceptions such as errors, warnings or notifications from an application or system.
All the Email Alerts are explained in this format
Below are just sample exceptions, BA has to update the table as per the given process in scope
#
Description
Category
Remarks/Reading Criteria
LLM Call
LLM rate limit / timeout / provider error. Action: retry up to 2 times (backoff); if still failing, escalate.
Subject: <Process>_LLMTimeoutOrRateLimit_<DateTime> Body: Error code + retries attempted + run/correlation id + last step
Tool / API Call
Tool/API failure (4xx/5xx), schema mismatch, or unexpected response. Action: stop; log request/response metadata; escalate to Dev/IT.
Subject: <Process>_ToolOrAPIError_<DateTime> Body: Endpoint/tool + error + payload metadata (no sensitive data) + run id
Access / SSO
Access denied / SSO failure / permissions missing for system or file share. Action: stop; request access; do not proceed with partial context.
Subject: <Process>_AccessDenied_<DateTime> Body: System + resource path + account used + error message + access needed
UI Interaction
UI element not found / UI changed / pop-up blocking. Action: capture screenshot; stop; route to Dev support.
Subject: <Process>_UIChangeOrElementNotFound_<DateTime> Body: Step + screenshot ref + window title + selector/context + run id
Input Quality
Poor scan / unreadable doc / transcript quality causes extraction failure. Action: request better input or manual confirmation; mark as blocked.
Subject: <Process>_InputQualityIssue_<DateTime> Body: What failed + sample evidence + remediation request + record reference
Environment / Dependency
Non-prod/prod dependency unavailable (network, app outage). Action: pause execution; retry later if transient; escalate if sustained.
Subject: <Process>_DependencyUnavailable_<DateTime> Body: Dependency + outage symptoms + impact + retry plan + run id

### Unknown exceptions
For any unknown exceptions, the robot should perform the following:
For business exceptions: send an e-mail to ABC@CC.com
For Application / Technical exceptions: send an e-mail to ABC@CC.com

## UAT Acceptance Criteria
This chapter highlights the expected User acceptance Criteria (UAT) with the business team.

### UAT Scope
User Acceptance Testing (UAT) will validate the end-to-end functioning of the IXP and agentic automation process, ensuring that the automation behaves as intended under realistic business scenarios with Business team stakeholders.
UAT test strategy, plan and scenarios to be prepared after the ADD is signed off.
Sample UAT Plan on BA Sharepoint (To be copied)
And the scope of those test scenarios would be based on in scope work that is agreed inside the ADD

### UAT Success Matrix
Metric
Description
Acceptance Threshold
UAT Success Rate
% of test cases passed successfully without manual intervention
≥ 80%
Prompt Response Accuracy
Correctness of IXP/Agent output vs expected business output
≥ 85% alignment
Error Handling
All exceptions are captured, logged, and routed as per the design
100% coverage

### Continuous Improvement & Prompt Maintenance
Activity
Description
Frequency
Owner
Prompt Evaluation
Review AI responses against expected outcomes
Monthly or upon major business change
Process Owner
Prompt Optimization
Update prompt instructions based on drift or failure patterns
Quarterly / as required
Process Owner
Feedback Loop
Gather user feedback for prompt refinement
Ongoing
CoE
Version Control
Maintain prompt versions and change logs
Every update cycle
CoE

## Reporting Requirements
< Out of the box Orchestrator provides a monitoring solution that gives you real-time metrics to help you keep an eye on the health and state of your system. Be it regarding Machines, Queues and Queues SLA, or Processes, you can check the state of your system up to the last 30 days.:
BA to study the Reporting Guide for more information on custom reports before even ADD(if in scope), and can be refined during ADD with granular information >
Orchestrator Tile Name
Description
Insights, OOB or Custom
Overview
Aggregated overview data from all your folders (job count and statuses, transaction count and statuses)
Machines
Aggregated machine data from all your folders. See details about machine monitoring and dashboards at the folder level.
Process
Aggregated processes data from all your folders. See details about processes monitoring and dashboards at the folder level.
Queues
Aggregated queues data from all your folders. See details about queue monitoring and dashboards at the folder level.
SLAs
Aggregated SLA data from all your folders. See details about SLA monitoring dashboards at the folder level.
Licenses, API Audits, Unattened sessions
Sharing below some Agentic KPIs, these are OOB, more information available on this Uipath Docs Link
#
Agentic KPI, Metrics
What it tells
Simple definition
How to measure (easy)
Total Jobs
Adoption / workload
Total count of completed agent executions over a selected period
Agents/Observability “Jobs” count (filter by agent, folder, time range)
Success Rate
Reliability
% of agent runs that complete successfully (vs failure)
Success rate in Agents monitoring/Overview; segment by agent/version/time window
Average Response Time
Speed / efficiency
Average time for an agent run to complete (or respond)
Avg response time in Agents monitoring; compare before/after changes
Agent Unit Consumption
Cost / consumption
Total agent unit usage for the selected period (and by agent)
Agent unit consumption analytics; identify “top costly” agents
Health Status / Indicators
Operational health
Platform health state (e.g., Healthy / Degraded) reflecting stability trends
Health indicator on deployed agent view; monitor degraded status alerts
Feedback Trend
User-perceived quality
Sentiment direction over time (positive vs negative feedback)
Feedback dashboard trend chart; correlate to releases/changes
Execution Traces (Run-level audit)
Traceability / root-cause
Ability to inspect each run’s steps: inputs/outputs, tool calls, timings, errors
Open a run → Trace view; review node statuses, timestamps, error spans

## Risk Mitigation plan and Change Management Considerations
This section includes the changes in Operations in Disclosure Review process
<Project PM to discuss the fallback option for complete bot failure with RPA COE team, that is outside the scope of ADD>
Business / Process changes
#
Process Step
Change description
Change impact on RPA
Due date
Status*
1
NA
2
NA
3
4
*Status: Registered, Rejected, Accepted
Application / Infrastructure changes (Not Applicable)
#
Process Step
Change description
Change impact on RPA
Due date
Status*
1
<Step# and Step>
NA
2
NA
3
4
*Status: Registered, Rejected, Accepted
Please follow the guide below when requesting Changes/Updates/Enhancements to the delivered automation.
This section is added just for placing the guide link here
<Change Request Guidelines Link>

## Abbreviations

### Abbreviations
Explain the terms that are used in this ADD template <updating some sample Terms here for reference purpose only>
#
Terminology
Descriptions
Remarks(optional)
RPA
Robotic Process Automation
RPA
DU
Document Understanding
DU
F&A
Finance & Accounting
F&A
SME
Subject Matter expert
SME
SLA
Service Level Agreement
SLA
KPIs
Key performance Indicators
KPIs
LLM
Large Language model
LLM
RAG
Retrieval-Augmented Generation
RAG
IXP
Integration Experience Platform
IXP
Agent
Autonomous software entity performing tasks
Agent
Guardrail
Safety or validation mechanism for AI outputs
Guardrail
Context Grounding
The practice of anchoring AI outputs strictly to verified input data or sources, preventing the model from guessing or hallucinating when information is missing
