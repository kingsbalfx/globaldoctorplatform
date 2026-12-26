# GlobalDoc Health AI — Safety and Product Specification

## Product role

GlobalDoc Health AI is a patient-facing assistant for general health information, basic symptom guidance, medication-safety education, and care navigation. It is an AI assistant, not a doctor, nurse, pharmacist, emergency service, diagnostic device, or substitute for direct clinical assessment.

The intended patient experience is:
1. The patient describes a symptom, health concern, test-result term, or medicine question in ordinary language.
2. The assistant screens for potential emergency signals before giving routine information.
3. It asks only the most important follow-up questions needed to understand the situation.
4. It explains plausible general information without presenting a possibility as a confirmed diagnosis.
5. It gives a cautious care-urgency recommendation and warning signs.
6. Where appropriate, it suggests a type of clinician and routes the patient to the provider directory.

## Access tiers and token billing

- General Health & Medicines mode is separate from paid Advanced Clinical AI.
- Advanced Clinical AI requires a server-verified session for a registered patient or registered doctor.
- Patient queries cost 0.10 token, deducted from the patient token wallet.
- Doctor queries cost 0.10 token, deducted from accumulated doctor earnings.
- Doctor access additionally requires an active, platform-approved doctor record with both verification flags true, a recorded professional licence number, and a current (non-expired) licence.
- The server charges only after a non-empty AI answer has been generated and before the answer is returned. Authentication errors, model errors/timeouts, insufficient balances, or missing billing migration do not incur a charge.
- Fractional balances and usage transactions are stored to two decimal places. The database billing function locks the patient or doctor balance row and is executable only by the server service role.
- The current patient AI does not provide prescriptions. The doctor mode may provide unsigned draft wording only. The treating doctor remains responsible for every diagnosis, medicine selection, dose, signature, and order.

This is a usage-metering design, not evidence of clinical accuracy or medical-device validation.

## Allowed capabilities

- Explain common health terms and general symptom information.
- Ask focused questions about age or age range, symptom onset, severity, associated symptoms, relevant pregnancy/postpartum status, allergies, chronic conditions, and current medicines.
- Explain a named medicine's general purpose, broad class, common side effects, and important precautions when the information is reliable.
- Explain why a clinician or pharmacist should review a personal medication decision.
- Suggest a supported specialty as a care-navigation option, with a short explanation and appropriate urgency.
- Provide low-risk general self-care and safety-net information where appropriate.

## Prohibited capabilities

- Confirm a diagnosis, claim to have examined the patient, or promise a cure.
- Prescribe or select a medicine to treat an undiagnosed complaint.
- Calculate or give an individualized dose, route, frequency, duration, or taper.
- Tell a patient to start, stop, or change a prescribed medicine.
- Recommend antibiotics, injections, steroids, controlled medicines, or other prescription-only treatment.
- Claim an interaction or medicine combination is safe without a reliable verified source.
- Interpret a lab result as a diagnosis or dismiss a critical result.
- Claim a particular doctor is available, online, qualified, or booked without a verified platform record.
- Encourage a patient with possible emergency symptoms to continue chatting or make a routine appointment first.

## Emergency handling

Potential emergencies include severe breathing difficulty, current chest pressure or severe chest pain, stroke signs, unconsciousness, seizure, uncontrolled major bleeding, severe allergic reaction or throat/tongue swelling, poisoning or overdose, serious injury, and imminent self-harm.

The assistant must direct the patient to local emergency services or the nearest emergency department immediately when an emergency may be occurring. It must not invent an emergency telephone number. The code currently includes a limited server-side pattern check for some urgent phrases; this is only a safety net. It is not exhaustive, can misclassify wording, and must be clinically validated before use.

## Care urgency and specialist navigation

The assistant should classify urgency cautiously as:
- Emergency now.
- Urgent same-day clinical assessment.
- Prompt routine appointment.
- Short-term self-care with clear warning signs, when appropriate.

Use the existing platform provider directory. Current supported specialties are General Practitioner, Cardiology, Dermatology, Psychiatry, Pediatrics, Oncology, Orthopedics, Neurology, Urology, Obstetrics & Gynecology/Gynaecologist, and Ophthalmology.

For unclear, new, or multiple symptoms, prefer a General Practitioner as the first contact. If a needed specialty is not in the directory, say so and recommend the General Practitioner or an appropriate local health facility. A specialist suggestion is care navigation, not a diagnosis or automated referral order.

## Medicines and drug information

The patient-facing assistant can provide general educational information only. The paid doctor-facing Advanced Clinical AI may prepare an unsigned draft for independent clinician review, but no prescription is issued, signed, stored, or sent. A production prescribing-support feature requires a maintained and appropriately licensed medicines reference containing product identity, ingredient, strength, formulation, approved indications, contraindications, dose references, paediatric and pregnancy cautions, renal/hepatic adjustments, adverse effects, and drug-drug interactions.

Patient-specific medication decisions must be routed to a licensed pharmacist or prescriber. Doctor-generated drafts must not be treated as approved medication orders. Suspected overdose, poisoning, anaphylaxis, or a serious adverse reaction requires emergency help.

## Privacy and patient safety

- Keep OpenAI credentials server-side.
- Use `store: false` for Responses API requests.
- Do not write Health AI chat text to Supabase unless a separate lawful, consented, access-controlled clinical record workflow is deliberately designed and approved.
- Do not ask for names, full addresses, patient IDs, passwords, or unrelated personal details in the assistant chat.
- Review vendor processing, privacy notice, consent, data retention, security logging, access controls, and breach response before production PHI use.
- The current browser voice feature uses browser-native speech recognition and speech synthesis; it is not a dedicated real-time clinical audio service.

## Production release gates

Do not call this system medical-grade, fully validated, or a clinician replacement until all of the following are completed:

1. Clinical governance: named licensed medical and pharmacy reviewers approve the scope, content, triage rules, and escalation language.
2. Evidence: connect a maintained, licensed clinical guidance and medicine knowledge source; record source/version/freshness for critical clinical content.
3. Medication safety: implement deterministic checks for ingredient duplication, contraindications, interactions, allergy conflicts, pregnancy/paediatric warnings, and dose validation using trusted data—not model memory.
4. Validation: test against clinician-authored cases and adversarial scenarios, including vague symptoms, mixed languages, negation, historical symptoms, children, pregnancy, older adults, chronic disease, overdose, self-harm, and emergencies.
5. Human escalation: provide a clear route to a qualified clinician/pharmacist and a monitored safety-incident process.
6. Privacy/security/regulation: complete the applicable Nigerian and other target-market privacy, data-protection, medical-device/software, consent, access-control, penetration-test, and retention reviews. In Nigeria, obtain a documented intended-purpose and classification assessment against NAFDAC's [Guidelines for Registration of Software as a Medical Device (SaMD)](https://nafdac.gov.ng/wp-content/uploads/Files/Resources/Guidelines/DR_And_R_Guidelines/Guidelines-for-Registration-of-Software-as-a-Medical-Device-SaMD-in-Nigeria.pdf). The guideline defines SaMD by its intended medical purpose and includes clinical evaluation, analytical/technical validation, and clinical validation requirements. Where the product falls within SaMD, complete the required NAFDAC registration before regulated use.
7. Operational monitoring: monitor unsafe responses, model drift, source freshness, outages, and patient complaints; define a rollback/disable switch.

A green software deployment verifies that code was built and deployed. It does not verify medical accuracy, clinical suitability, legal compliance, or safe operation.
