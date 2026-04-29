/**
 * Canonical ADD section metadata used by downstream stages when they consume
 * an approved ADD. ADD generation itself is template-driven via
 * `prompts/builder.ts`; keep this file free of legacy prompt text so imports
 * for ASDD/Test Cases/CodeGen do not carry the old hardcoded generator.
 */

export const ADD_SECTIONS: readonly { key: string; label: string }[] = [
  { key: 'document_version_history', label: 'Document Version History' },
  { key: 'signoff', label: 'Agent Design Document Sign-Off' },
  { key: 'purpose', label: 'Purpose of the Document' },
  { key: 'key_roles_contacts', label: 'Key Roles & Contacts' },
  { key: 'objectives', label: 'Objectives' },
  { key: 'prerequisites', label: 'Minimum Prerequisites for Automation' },
  { key: 'process_overview_business_case', label: 'Process Overview and Business Case' },
  { key: 'applications_used', label: 'Applications Used in the Process' },
  { key: 'as_is_process_map', label: 'As-Is Process Map' },
  { key: 'keystrokes_as_is', label: 'Keystrokes Steps (AS-IS)' },
  { key: 'process_overview_to_be', label: 'Process Overview (TO-BE)' },
  { key: 'to_be_functional_map', label: 'To-Be Functional Process Map' },
  { key: 'functional_requirements', label: 'Functional Requirements' },
  { key: 'non_functional_requirements', label: 'Non-Functional Requirements' },
  { key: 'solution_io_integration', label: 'Solution Input/Output Integration & Contexts' },
  { key: 'ixp_taxonomy', label: 'IxP Taxonomy' },
  { key: 'out_of_scope', label: 'Out of Scope for Automation' },
  { key: 'known_business_exceptions', label: 'Known Business Exceptions' },
  { key: 'known_technical_exceptions', label: 'Known Application / Technical Exceptions' },
  { key: 'unknown_exceptions', label: 'Unknown Exceptions' },
  { key: 'uat_scope', label: 'UAT Scope' },
  { key: 'uat_success_matrix', label: 'UAT Success Matrix' },
  { key: 'continuous_improvement', label: 'Continuous Improvement & Prompt Maintenance' },
  { key: 'reporting_requirements', label: 'Reporting Requirements' },
  { key: 'risk_mitigation', label: 'Risk Mitigation & Change Management Considerations' },
  { key: 'abbreviations', label: 'Abbreviations' },
];

export const ADD_SECTION_KEYS: readonly string[] = ADD_SECTIONS.map((s) => s.key);
