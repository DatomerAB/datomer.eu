// Mirrors DatomerAB/Par config/license_tiers.json (limits) and the plan labels in
// config/sales_tier_packages.json. Values are [Free, Plus, Pro]; -1 means no limit.
export const planLimits = [
  { key: 'max_messages_per_day', en: 'Chat replies per day', sv: 'Chattsvar per dag', values: [50, 500, 1000] },
  { key: 'message_grace_replies', en: 'Extra replies over 24 hours, once a month, when the daily ones run out', sv: 'Extra svar under 24 timmar, en gång i månaden, när dagens är slut', values: [25, 25, 25] },
  { key: 'max_web_searches_per_day', en: 'Web searches per day', sv: 'Webbsökningar per dag', values: [10, 100, 250] },
  { key: 'max_images_per_month', en: 'Images analysed per month', sv: 'Analyserade bilder per månad', values: [10, 200, 500] },
  { key: 'max_files_per_day', en: 'Files analysed per day', sv: 'Analyserade filer per dag', values: [5, 50, 150] },
  { key: 'max_file_mib', en: 'Largest file (MiB)', sv: 'Största fil (MiB)', values: [10, 50, 100] },
  { key: 'max_attachments_per_message', en: 'Attachments per message', sv: 'Bilagor per meddelande', values: [1, 5, 10] },
  { key: 'max_actions_per_month', en: 'Summaries and action lists per month', sv: 'Sammanfattningar och att-göra-listor per månad', values: [20, 200, 500] },
  { key: 'max_documents_per_month', en: 'New documents and calendar files per month', sv: 'Nya dokument och kalenderfiler per månad', values: [5, 50, 200] },
  { key: 'max_workflow_runs_per_month', en: 'Workflow runs per month', sv: 'Arbetsflödeskörningar per månad', values: [3, 30, 100] },
  { key: 'max_memories', en: 'Saved memories', sv: 'Sparade minnen', values: [100, 2000, 10000] },
  { key: 'max_profiles', en: 'Personas', sv: 'Personor', values: [1, 5, 20] },
  { key: 'max_tone_profiles', en: 'Custom response styles', sv: 'Egna svarsstilar', values: [1, 10, 30] },
  { key: 'max_routines', en: 'Active routines', sv: 'Aktiva rutiner', values: [1, 10, 50] },
  { key: 'max_connections', en: 'Connected accounts', sv: 'Anslutna konton', values: [1, 5, 20] },
  { key: 'max_knowledge_sources', en: 'Document folders', sv: 'Dokumentmappar', values: [1, 5, 20] },
  { key: 'max_workflow_templates', en: 'Custom workflow templates', sv: 'Egna arbetsflödesmallar', values: [1, 10, 50] },
  { key: 'max_paired_devices', en: 'Paired devices', sv: 'Parkopplade enheter', values: [1, 2, 10] },
  // The license counts the owner; the table shows the members besides them.
  { key: 'max_hub_members', en: 'Household member profiles besides you', sv: 'Profiler för hushållsmedlemmar utöver dig', values: [1, 1, 11], countsOwner: true },
  { key: 'history_recall_days', en: 'Past conversations recalled automatically', sv: 'Tidigare konversationer som återkallas automatiskt', values: [30, -1, -1], unit: 'days' },
]
