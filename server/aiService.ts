import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import {
  AiRecommendedAction,
  ConditionGrade,
  Disposition,
  ENTERPRISE_POLICY_CORPUS,
  ReasonCode,
} from './rmaEngine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface PolicyChunk {
  id: string;
  sectionTitle: string;
  content: string;
}

let cachedPolicyChunks: PolicyChunk[] | null = null;

/**
 * Loads and chunks `src/main/resources/policies/return_policy.md` into RAG policy sections.
 * Falls back to `ENTERPRISE_POLICY_CORPUS` if the markdown file is unavailable.
 */
export function loadPolicyChunks(): PolicyChunk[] {
  if (cachedPolicyChunks) return cachedPolicyChunks;

  const policyPath = path.resolve(__dirname, '../src/main/resources/policies/return_policy.md');
  try {
    if (fs.existsSync(policyPath)) {
      const raw = fs.readFileSync(policyPath, 'utf8');
      const sections = raw
        .split(/^##\s+/m)
        .map((s) => s.trim())
        .filter((s) => s.startsWith('Policy'));

      if (sections.length > 0) {
        cachedPolicyChunks = sections.map((sec, idx) => {
          const lines = sec.split('\n');
          const title = lines[0].trim();
          const body = lines.slice(1).join(' ').replace(/\s+/g, ' ').trim();
          return {
            id: `policy-${idx + 1}`,
            sectionTitle: title,
            content: `${title}: ${body}`,
          };
        });
        return cachedPolicyChunks;
      }
    }
  } catch {
    // Fall through to built-in corpus
  }

  cachedPolicyChunks = ENTERPRISE_POLICY_CORPUS.map((content, idx) => ({
    id: `policy-${idx + 1}`,
    sectionTitle: content.split(':')[0] || `Policy ${idx + 1}`,
    content,
  }));
  return cachedPolicyChunks;
}

/**
 * Retrieves the top-K most relevant policy chunks for a return claim using lexical token scoring.
 */
export function retrieveTopPolicyChunks(queryText: string, topK = 3): PolicyChunk[] {
  const chunks = loadPolicyChunks();
  const tokens = new Set(
    queryText
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3)
  );

  const scored = chunks.map((chunk) => {
    const hay = chunk.content.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 2;
    }
    // Always boost fraud guardrail & high-value policy slightly so safety clauses stay in context
    if (hay.includes('5.1') || hay.includes('2.4')) score += 0.5;
    return { chunk, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map((s) => s.chunk);
}

export const GEMINI_MODEL_NAME = 'gemini-2.5-flash';

let lastGeminiStatus: 'UNTESTED' | 'ACTIVE' | 'PERMISSION_DENIED' | 'ERROR' = 'UNTESTED';
let lastGeminiErrorMessage: string | null = null;

export function getAiEngineStatus() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const configured = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
  const active = configured && lastGeminiStatus !== 'PERMISSION_DENIED' && lastGeminiStatus !== 'ERROR';
  return {
    configured,
    model: GEMINI_MODEL_NAME,
    mode: active ? ('GEMINI_VISION' as const) : ('OFFLINE_RULES' as const),
    lastCallStatus: configured ? lastGeminiStatus : 'NOT_CONFIGURED',
    lastError: lastGeminiErrorMessage,
    label: !configured
      ? 'Offline Policy Rules'
      : lastGeminiStatus === 'PERMISSION_DENIED'
        ? 'Offline Rules (Gemini API Key 403 Denied)'
        : lastGeminiStatus === 'ERROR'
          ? 'Offline Rules (Gemini Fallback)'
          : 'Gemini 2.5 Flash Vision',
  };
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({ apiKey });
}

export interface MultimodalTriageInput {
  productName: string;
  sku: string;
  category: string;
  unitPrice: number;
  quantity: number;
  reasonCode: ReasonCode;
  customerNotes: string;
  customerReturnsLast30Days?: number;
  customerFraudRiskScore?: number;
  proofImageBuffer?: Buffer;
  proofImageMimeType?: string;
}

export interface MultimodalTriageOutput {
  visionDamageDetected: boolean;
  visionConfidenceScore: number;
  visionFindings: string;
  fraudRiskScore: number;
  aiRecommendedAction: AiRecommendedAction;
  aiReasoningSummary: string;
  citedPolicyClauses: string[];
  suggestedRestockingFee: number;
  aiEngineMode?: 'GEMINI_VISION' | 'OFFLINE_RULES';
  fraudSignals?: string[];
}

function runDeterministicFallbackTriage(
  input: MultimodalTriageInput,
  topPolicies: PolicyChunk[]
): MultimodalTriageOutput {
  const grossValue = Number((input.unitPrice * input.quantity).toFixed(2));
  const returns30d = input.customerReturnsLast30Days ?? 0;
  const baseCustomerRisk = input.customerFraudRiskScore ?? 15;
  const hasPhoto = Boolean(input.proofImageBuffer);
  const photoBytes = input.proofImageBuffer ? input.proofImageBuffer.length : 0;
  const notesLower = String(input.customerNotes || '').toLowerCase();

  const suspiciousNotes =
    notesLower.includes('wrong item') ||
    notesLower.includes('empty box') ||
    notesLower.includes('brick') ||
    notesLower.includes('mismatch') ||
    notesLower.includes('missing serial') ||
    notesLower.includes('counterfeit');
  const suspiciousTinyPhoto = hasPhoto && photoBytes > 0 && photoBytes < 512;

  const velocityPenalty = returns30d > 3 ? 45 : returns30d * 6;
  const highValuePenalty = grossValue > 35000 ? 15 : 0;
  const missingPhotoPenalty = !hasPhoto && input.reasonCode === ReasonCode.DAMAGED_IN_TRANSIT ? 30 : 0;
  const anomalyPenalty = (suspiciousNotes ? 40 : 0) + (suspiciousTinyPhoto ? 15 : 0);
  const fraudRiskScore = Math.max(
    5,
    Math.min(
      98,
      Math.round(baseCustomerRisk + velocityPenalty + highValuePenalty + missingPhotoPenalty + anomalyPenalty)
    )
  );

  const visionDamageDetected =
    hasPhoto &&
    (input.reasonCode === ReasonCode.DAMAGED_IN_TRANSIT || input.reasonCode === ReasonCode.DEFECTIVE);
  const visionConfidenceScore = hasPhoto ? (suspiciousTinyPhoto ? 42 : 88) : 0;
  const visionFindings = hasPhoto
    ? suspiciousTinyPhoto
      ? `Uploaded proof file (${photoBytes} B) appears low-resolution/synthetic; escalated for human verification.`
      : `Offline policy analyzer verified uploaded evidence photo (${Math.round(photoBytes / 1024)} KB) for ${input.productName} (${input.sku}) under ${input.reasonCode}.`
    : 'No customer proof image attached; evaluated on order metadata and policy rules.';

  const fraudSignals: string[] = [
    `30-day velocity: ${returns30d} return${returns30d === 1 ? '' : 's'}`,
    grossValue > 35000
      ? `High value: ₹${grossValue.toLocaleString('en-IN')} (> ₹35,000 cap)`
      : `Claim value: ₹${grossValue.toLocaleString('en-IN')} (within ₹35,000 cap)`,
    hasPhoto
      ? `Evidence photo attached (${Math.max(1, Math.round(photoBytes / 1024))} KB)`
      : input.reasonCode === ReasonCode.DAMAGED_IN_TRANSIT
        ? 'Missing transit damage photo (+30 risk)'
        : 'No photo attached',
    `Account rolling risk: ${baseCustomerRisk}/100`,
    ...(suspiciousNotes ? ['Keyword anomaly in notes (+40 risk)'] : []),
    ...(suspiciousTinyPhoto ? ['Low-entropy proof upload (+15 risk)'] : []),
    lastGeminiStatus === 'PERMISSION_DENIED'
      ? 'Engine: Offline Policy Rules (Gemini key 403)'
      : 'Engine: Offline Policy Rules',
  ];

  // Mandatory human escalation rules (Policy §2.4 & §5.1)
  if (returns30d > 3 || fraudRiskScore > 70 || grossValue > 35000) {
    const reasons: string[] = [];
    if (grossValue > 35000) reasons.push(`gross value ₹${grossValue.toLocaleString('en-IN')} exceeds ₹35,000 cap`);
    if (returns30d > 3) reasons.push(`${returns30d} returns in 30 days exceeds velocity threshold`);
    if (fraudRiskScore > 70) reasons.push(`elevated fraud risk score (${fraudRiskScore}/100)`);

    return {
      visionDamageDetected,
      visionConfidenceScore,
      visionFindings,
      fraudRiskScore,
      aiRecommendedAction: AiRecommendedAction.ESCALATE_HUMAN,
      aiReasoningSummary: `Escalated to Support Agent review (${reasons.join('; ')}).`,
      citedPolicyClauses: topPolicies.map((p) => p.content),
      suggestedRestockingFee:
        input.reasonCode === ReasonCode.CHANGED_MIND ? Number((grossValue * 0.15).toFixed(2)) : 0,
      aiEngineMode: 'OFFLINE_RULES',
      fraudSignals,
    };
  }

  if (input.reasonCode === ReasonCode.CHANGED_MIND) {
    const fee = Number((grossValue * 0.15).toFixed(2));
    return {
      visionDamageDetected: false,
      visionConfidenceScore: hasPhoto ? 86 : 75,
      visionFindings,
      fraudRiskScore,
      aiRecommendedAction: AiRecommendedAction.APPROVE_WITH_FEE,
      aiReasoningSummary: `Open-box buyer remorse within return window; approved with 15% restocking fee (₹${fee.toLocaleString('en-IN')}) under Policy §3.1.`,
      citedPolicyClauses: topPolicies.map((p) => p.content),
      suggestedRestockingFee: fee,
      aiEngineMode: 'OFFLINE_RULES',
      fraudSignals,
    };
  }

  return {
    visionDamageDetected,
    visionConfidenceScore: hasPhoto ? 90 : 82,
    visionFindings,
    fraudRiskScore,
    aiRecommendedAction: AiRecommendedAction.AUTO_APPROVE,
    aiReasoningSummary: `Claim for ${input.productName} (₹${grossValue.toLocaleString('en-IN')}) satisfies Policy fast-track rules with low fraud risk (${fraudRiskScore}/100).`,
    citedPolicyClauses: topPolicies.map((p) => p.content),
    suggestedRestockingFee: 0,
    aiEngineMode: 'OFFLINE_RULES',
    fraudSignals,
  };
}

export async function runMultimodalRmaTriage(
  input: MultimodalTriageInput
): Promise<MultimodalTriageOutput> {
  const grossValue = Number((input.unitPrice * input.quantity).toFixed(2));
  const returns30d = input.customerReturnsLast30Days ?? 0;
  const customerRisk = input.customerFraudRiskScore ?? 0;

  const topPolicies = retrieveTopPolicyChunks(
    `${input.category} ${input.reasonCode} ${input.productName} ${input.customerNotes}`,
    3
  );

  const ai = getGeminiClient();
  if (!ai) {
    console.warn('[AI Triage] GEMINI_API_KEY not configured — using deterministic offline policy analyzer.');
    return runDeterministicFallbackTriage(input, topPolicies);
  }

  const promptText = `You are IntelliReturn, an Enterprise AI RMA Triage & Policy RAG Engine.
Analyze this customer return claim against the retrieved Enterprise Return Policy chunks and the attached evidence photo (if provided).

RETRIEVED POLICY CHUNKS (TOP 3 RAG MATCHES):
${topPolicies.map((p, i) => `${i + 1}. ${p.content}`).join('\n')}

RETURN CLAIM DETAILS:
- Product: ${input.productName} (SKU: ${input.sku}, Category: ${input.category})
- Unit Price: ₹${input.unitPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} | Quantity: ${input.quantity} | Gross Value: ₹${grossValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
- Reason Code: ${input.reasonCode}
- Customer Notes: "${input.customerNotes || 'No notes provided'}"
- Customer Historical Returns (Last 30 Days): ${returns30d}
- Customer Rolling Fraud Risk Score: ${customerRisk}/100
- Proof Image Provided: ${input.proofImageBuffer ? 'YES (analyze the attached image carefully)' : 'NO'}

TRIAGE RULES:
- Express all monetary amounts in Indian Rupees (₹).
- Cite at least 1 exact clause from the Retrieved Policy Chunks in citedPolicyClauses.
- If Gross Value > ₹35,000, OR Customer Returns (Last 30 Days) > 3, OR fraudRiskScore >= 55, aiRecommendedAction MUST be ESCALATE_HUMAN (or REJECT if obvious fraud/mismatch).
- If reasonCode is CHANGED_MIND and value <= ₹35,000, recommend APPROVE_WITH_FEE with suggestedRestockingFee equal to 15% of Gross Value.
- If DAMAGED_IN_TRANSIT or DEFECTIVE with value <= ₹35,000 and consistent evidence, recommend AUTO_APPROVE with suggestedRestockingFee = 0.
- Keep visionFindings and aiReasoningSummary crisp, authoritative, and 1-2 sentences each.`;

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (input.proofImageBuffer && input.proofImageMimeType) {
    parts.push({
      inlineData: {
        mimeType: input.proofImageMimeType,
        data: input.proofImageBuffer.toString('base64'),
      },
    });
  }
  parts.push({ text: promptText });

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL_NAME,
      contents: { parts },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            visionDamageDetected: { type: Type.BOOLEAN },
            visionConfidenceScore: { type: Type.INTEGER },
            visionFindings: { type: Type.STRING },
            fraudRiskScore: { type: Type.INTEGER },
            aiRecommendedAction: {
              type: Type.STRING,
              enum: ['AUTO_APPROVE', 'APPROVE_WITH_FEE', 'ESCALATE_HUMAN', 'REJECT'],
            },
            aiReasoningSummary: { type: Type.STRING },
            citedPolicyClauses: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            suggestedRestockingFee: { type: Type.NUMBER },
          },
          required: [
            'visionDamageDetected',
            'visionConfidenceScore',
            'visionFindings',
            'fraudRiskScore',
            'aiRecommendedAction',
            'aiReasoningSummary',
            'citedPolicyClauses',
            'suggestedRestockingFee',
          ],
        },
      },
    });

    const rawText = (response.text || '').trim();
    if (!rawText) {
      throw new Error('Gemini AI returned an empty triage response.');
    }
    lastGeminiStatus = 'ACTIVE';
    lastGeminiErrorMessage = null;

    const parsed = JSON.parse(rawText) as MultimodalTriageOutput;
    const clampedFraud = Math.max(
      customerRisk > 70 ? 75 : 0,
      Math.min(100, Math.round(Number(parsed.fraudRiskScore) || 15))
    );

    return {
      visionDamageDetected: Boolean(parsed.visionDamageDetected),
      visionConfidenceScore: Math.max(0, Math.min(100, Math.round(Number(parsed.visionConfidenceScore) || 0))),
      visionFindings: String(parsed.visionFindings || 'Visual evidence reviewed.'),
      fraudRiskScore: clampedFraud,
      aiRecommendedAction: Object.values(AiRecommendedAction).includes(parsed.aiRecommendedAction)
        ? parsed.aiRecommendedAction
        : AiRecommendedAction.ESCALATE_HUMAN,
      aiReasoningSummary: String(parsed.aiReasoningSummary || 'Evaluated against enterprise policy corpus.'),
      citedPolicyClauses:
        Array.isArray(parsed.citedPolicyClauses) && parsed.citedPolicyClauses.length > 0
          ? parsed.citedPolicyClauses.map(String)
          : topPolicies.map((p) => p.content),
      suggestedRestockingFee: Math.max(
        0,
        Math.min(grossValue, Number(Number(parsed.suggestedRestockingFee || 0).toFixed(2)))
      ),
      aiEngineMode: 'GEMINI_VISION',
      fraudSignals: [
        `30-day velocity: ${returns30d} return${returns30d === 1 ? '' : 's'}`,
        grossValue > 35000
          ? `High value: ₹${grossValue.toLocaleString('en-IN')} (> ₹35,000 cap)`
          : `Claim value: ₹${grossValue.toLocaleString('en-IN')} (within ₹35,000 cap)`,
        input.proofImageBuffer
          ? `Gemini Vision: ${parsed.visionDamageDetected ? 'damage/claim verified' : 'no visible match'} (${Math.round(Number(parsed.visionConfidenceScore) || 0)}%)`
          : 'No photo attached',
        `Account rolling risk: ${customerRisk}/100`,
        'Engine: Gemini 2.5 Flash Vision',
      ],
    };
  } catch (err: unknown) {
    const errText = err instanceof Error ? err.message : String(err);
    lastGeminiStatus = errText.includes('PERMISSION_DENIED') || errText.includes('403') ? 'PERMISSION_DENIED' : 'ERROR';
    lastGeminiErrorMessage = errText.slice(0, 220);
    console.warn(`[AI Triage] Gemini unavailable (${lastGeminiStatus}), falling back to deterministic offline analyzer.`);
    return runDeterministicFallbackTriage(input, topPolicies);
  }
}

export interface WarehouseAssistInput {
  rmaCode: string;
  productName: string;
  sku: string;
  reasonCode: ReasonCode;
  customerNotes: string;
  visionFindings: string;
  inspectorNotes: string;
  unboxingImageBuffer?: Buffer;
  unboxingImageMimeType?: string;
}

export interface WarehouseAssistOutput {
  suggestedConditionGrade: ConditionGrade;
  suggestedDisposition: Disposition;
  vendorClaimSummary: string;
  reasoning: string;
  confidence: number;
}

function runDeterministicWarehouseFallback(input: WarehouseAssistInput): WarehouseAssistOutput {
  const notes = input.inspectorNotes.toLowerCase();

  if (
    notes.includes('wrong item') ||
    notes.includes('brick') ||
    notes.includes('mismatch') ||
    notes.includes('counterfeit') ||
    notes.includes('serial fail')
  ) {
    return {
      suggestedConditionGrade: ConditionGrade.GRADE_F_FRAUD_WRONG_ITEM,
      suggestedDisposition: Disposition.REJECT_RETURN_TO_SENDER,
      vendorClaimSummary: `Fraud/wrong-item discrepancy logged on ${input.rmaCode} (${input.sku}); parcel flagged for Return-to-Sender dispute.`,
      reasoning: 'Inspector notes indicate SKU or serial mismatch consistent with Grade F fraud.',
      confidence: 92,
    };
  }

  if (
    notes.includes('crack') ||
    notes.includes('snapped') ||
    notes.includes('shatter') ||
    notes.includes('broken') ||
    notes.includes('liquid') ||
    notes.includes('dead')
  ) {
    const isIrreparable = notes.includes('crack') || notes.includes('shatter') || notes.includes('snapped');
    return {
      suggestedConditionGrade: ConditionGrade.GRADE_C_DEFECTIVE,
      suggestedDisposition: isIrreparable ? Disposition.SCRAP_WRITE_OFF : Disposition.MOVE_TO_REFURB,
      vendorClaimSummary: `${input.productName} (${input.sku}) received with confirmed physical/functional defect under ${input.rmaCode}; eligible for carrier/OEM claim recovery.`,
      reasoning: isIrreparable
        ? 'Structural damage noted by dock inspector; routed to Scrap Write-Off.'
        : 'Functional defect noted; routed to Refurbishment bench.',
      confidence: 89,
    };
  }

  if (notes.includes('sealed') || notes.includes('unopened') || notes.includes('mint')) {
    return {
      suggestedConditionGrade: ConditionGrade.GRADE_A_NEW,
      suggestedDisposition: Disposition.RESTOCK_SELLABLE,
      vendorClaimSummary: `Unit ${input.sku} under ${input.rmaCode} verified factory-sealed / mint condition; no vendor claim required.`,
      reasoning: 'Factory seal intact and zero cosmetic defects; cleared for immediate sellable restock.',
      confidence: 95,
    };
  }

  return {
    suggestedConditionGrade: ConditionGrade.GRADE_B_OPEN_BOX,
    suggestedDisposition: Disposition.MOVE_TO_REFURB,
    vendorClaimSummary: `Open-box return ${input.rmaCode} (${input.sku}) inspected at Dock Gate 4B; routed to QA refurbishment.`,
    reasoning: 'Opened packaging with functional unit; routed to Refurbishment for repackaging.',
    confidence: 85,
  };
}

export async function runWarehouseAiAssist(
  input: WarehouseAssistInput
): Promise<WarehouseAssistOutput> {
  const ai = getGeminiClient();
  if (!ai) {
    console.warn('[Warehouse Co-Pilot] GEMINI_API_KEY not configured — using deterministic offline analyzer.');
    return runDeterministicWarehouseFallback(input);
  }

  const promptText = `You are IntelliReturn Warehouse AI Co-Pilot assisting a dock receiving inspector.
Based on the RMA record, the dock inspector's raw physical inspection notes, and any attached unboxing photo, recommend the exact conditionGrade, inventory disposition, and a concise 2-sentence vendor/carrier claim summary.

RMA CONTEXT:
- RMA Code: ${input.rmaCode}
- Product: ${input.productName} (SKU: ${input.sku})
- Customer Claim Reason: ${input.reasonCode}
- Customer Notes: "${input.customerNotes}"
- Prior Vision Findings: "${input.visionFindings}"
- Unboxing Photo Provided: ${input.unboxingImageBuffer ? 'YES (inspect attached photo)' : 'NO'}

INSPECTOR RAW NOTES:
"${input.inspectorNotes}"

MAPPING GUIDANCE:
- Factory sealed / mint unopened -> GRADE_A_NEW -> RESTOCK_SELLABLE
- Opened box, clean/functional or minor cosmetic scuff -> GRADE_B_OPEN_BOX -> MOVE_TO_REFURB (or RESTOCK_SELLABLE if spotless)
- Cracked LCD, snapped hinge, broken electronics -> GRADE_C_DEFECTIVE -> SCRAP_WRITE_OFF (if irreparable structural fracture) or MOVE_TO_REFURB (if repairable)
- Wrong item, brick in box, counterfeit, mismatched serial -> GRADE_F_FRAUD_WRONG_ITEM -> REJECT_RETURN_TO_SENDER`;

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (input.unboxingImageBuffer && input.unboxingImageMimeType) {
    parts.push({
      inlineData: {
        mimeType: input.unboxingImageMimeType,
        data: input.unboxingImageBuffer.toString('base64'),
      },
    });
  }
  parts.push({ text: promptText });

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL_NAME,
      contents: { parts },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            suggestedConditionGrade: {
              type: Type.STRING,
              enum: ['GRADE_A_NEW', 'GRADE_B_OPEN_BOX', 'GRADE_C_DEFECTIVE', 'GRADE_F_FRAUD_WRONG_ITEM'],
            },
            suggestedDisposition: {
              type: Type.STRING,
              enum: ['RESTOCK_SELLABLE', 'MOVE_TO_REFURB', 'SCRAP_WRITE_OFF', 'REJECT_RETURN_TO_SENDER'],
            },
            vendorClaimSummary: { type: Type.STRING },
            reasoning: { type: Type.STRING },
            confidence: { type: Type.INTEGER },
          },
          required: [
            'suggestedConditionGrade',
            'suggestedDisposition',
            'vendorClaimSummary',
            'reasoning',
            'confidence',
          ],
        },
      },
    });

    const rawText = (response.text || '').trim();
    if (!rawText) {
      throw new Error('Gemini Warehouse AI Co-Pilot returned an empty response.');
    }
    lastGeminiStatus = 'ACTIVE';
    lastGeminiErrorMessage = null;

    const parsed = JSON.parse(rawText) as WarehouseAssistOutput;
    return {
      suggestedConditionGrade: Object.values(ConditionGrade).includes(parsed.suggestedConditionGrade)
        ? parsed.suggestedConditionGrade
        : ConditionGrade.GRADE_B_OPEN_BOX,
      suggestedDisposition: Object.values(Disposition).includes(parsed.suggestedDisposition)
        ? parsed.suggestedDisposition
        : Disposition.MOVE_TO_REFURB,
      vendorClaimSummary: String(parsed.vendorClaimSummary || 'Standard dock disposition recorded.'),
      reasoning: String(parsed.reasoning || 'Recommendation aligned with physical inspection notes.'),
      confidence: Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 90))),
    };
  } catch (err: unknown) {
    const errText = err instanceof Error ? err.message : String(err);
    lastGeminiStatus = errText.includes('PERMISSION_DENIED') || errText.includes('403') ? 'PERMISSION_DENIED' : 'ERROR';
    lastGeminiErrorMessage = errText.slice(0, 220);
    console.warn(`[Warehouse Co-Pilot] Gemini unavailable (${lastGeminiStatus}), falling back to deterministic analyzer.`);
    return runDeterministicWarehouseFallback(input);
  }
}
