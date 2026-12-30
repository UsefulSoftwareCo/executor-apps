# Health Vietnam

Search healthvietnam.com's health articles in Vietnamese and English, its pages on conditions, drugs and vaccines, and its directory of clinics and healthcare jobs in Vietnam, and run its health calculators (`calculate_health_metric`, `get_clinical_methodology`, `recommend_clinical_tools`, `search_medical_guides`, `get_medical_knowledge_graph`, `search_medical_hubs`, `list_health_topics`, `get_health_quiz_methodology`, `calculate_vn_salary_benefits`, `search_medical_directory`, `search_healthcare_jobs`, `get_career_knowledge_graph`).

Interface: Health Vietnam's official remote MCP server at `https://healthvietnam.com/mcp` (Streamable HTTP, live tools read from the server). Every tool not marked read-only requires approval; all 12 current tools are read-only. The content comes from Health Vietnam and has not been checked by Executor. It is for information only, not medical advice; do not send personal health information. The server refuses requests without a User-Agent; `apps` sends one. It allows 12 requests a minute from one address, and a tool call uses about three.

Auth: none. The public server responds anonymously without credentials, so no account is declared.

Icon: Health Vietnam's official SVG mark (`64x64` vector mark).
