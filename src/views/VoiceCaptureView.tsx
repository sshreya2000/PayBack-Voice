import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Mic,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { getTodayIsoInTimezone } from '../lib/date';
import { apiFetch } from '../lib/firebase';
import { formatINR, rupeesToPaise } from '../lib/money';
import { workflowsApi } from '../services/apiClient';
import {
  createDealRecord,
  updateAndApproveDeal,
} from '../services/merchantRepo';
import type {
  ExtractedDealResult,
  ExtractedWorkflowStep,
  VoiceJobResponse,
  WorkflowStepType,
} from '../types/domain';
import { StatusLabel } from '../components/StatusLabel';

type LanguageOption = 'Auto' | 'English' | 'Hindi' | 'Kannada';

const SAMPLE_VOICE_SCENARIOS = [
  {
    label: 'English · Priya Teak Sofa',
    language: 'English' as LanguageOption,
    transcript:
      'Priya Sharma wants the 3-seater teak sofa. Quoted 27,000, offered 25,500 till Friday. Paid 2,000 advance. Remaining balance promised next Monday. Phone 9845022190.',
  },
  {
    label: 'Hindi/Hinglish · Split AC Deal',
    language: 'Hindi' as LanguageOption,
    transcript:
      'Ramesh Verma ko 1.5 ton inverter split AC diya hai. 38,000 quote tha, 36,500 final hua. 5,000 advance bola hai, baaki 31,500 Sunday tak UPI karenge.',
  },
  {
    label: 'Kannada/Mixed · Dining Table',
    language: 'Kannada' as LanguageOption,
    transcript:
      'Suresh Gowda 6-seater rosewood dining table kelidare. 32,000 final price, 4,000 advance kottidare, baaki amount next Wednesday kodthini antha helidare.',
  },
  {
    label: 'Multi-Stage · Sofa + Chairs + Advance',
    language: 'English' as LanguageOption,
    transcript:
      'Sanjana ordered sofa and 2 wooden chairs for 25,000. 5,000 advance will be received tomorrow via UPI, handover sofa tomorrow evening, and deliver remaining 2 wooden chairs after 2 days with balance 20,000.',
  },
];

export const VoiceCaptureView: React.FC = () => {
  const { merchant, customers, deals, setActiveNav, setSelectedDealId, showToast } = useMerchant();

  const [language, setLanguage] = useState<LanguageOption>('Auto');
  const [isRecording, setIsRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);

  const [jobState, setJobState] = useState<VoiceJobResponse | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [lastPayload, setLastPayload] = useState<Record<string, unknown> | null>(null);

  // Editable Extraction Review Form State
  const [reviewCustomerName, setReviewCustomerName] = useState('');
  const [reviewCustomerPhone, setReviewCustomerPhone] = useState('');
  const [reviewProductName, setReviewProductName] = useState('');
  const [reviewQuantity, setReviewQuantity] = useState('1');
  const [reviewQuoted, setReviewQuoted] = useState('');
  const [reviewAgreed, setReviewAgreed] = useState('');
  const [reviewDiscount, setReviewDiscount] = useState('0');
  const [reviewAdvanceMentioned, setReviewAdvanceMentioned] = useState('0');
  const [reviewOfferExpiry, setReviewOfferExpiry] = useState('');
  const [reviewDueDate, setReviewDueDate] = useState('');
  const [reviewTerms, setReviewTerms] = useState('');
  const [reviewPromises, setReviewPromises] = useState('');
  const [reviewWorkflowSteps, setReviewWorkflowSteps] = useState<ExtractedWorkflowStep[]>([]);
  const [savingDeal, setSavingDeal] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const peakRmsRef = useRef<number>(0);
  const activeSpeechFramesRef = useRef<number>(0);
  const recordedSecondsRef = useRef<number>(0);
  const [recordingSilent, setRecordingSilent] = useState(false);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      if (audioCtxRef.current) void audioCtxRef.current.close();
    };
  }, [audioUrl]);

  const resetReviewForm = () => {
    setReviewCustomerName('');
    setReviewCustomerPhone('');
    setReviewProductName('');
    setReviewQuantity('1');
    setReviewQuoted('');
    setReviewAgreed('');
    setReviewDiscount('0');
    setReviewAdvanceMentioned('0');
    setReviewOfferExpiry('');
    setReviewDueDate('');
    setReviewTerms('');
    setReviewPromises('');
    setReviewWorkflowSteps([]);
  };

  const populateReviewForm = (ext: ExtractedDealResult) => {
    setReviewCustomerName(ext.customerName || '');
    setReviewCustomerPhone(ext.customerPhone || '');
    setReviewProductName(ext.productName || '');
    setReviewQuantity(String(ext.quantity || 1));
    setReviewQuoted(ext.quotedPrice !== null ? String(ext.quotedPrice) : '');
    setReviewAgreed(ext.agreedPrice !== null ? String(ext.agreedPrice) : '');
    setReviewDiscount(ext.discount !== null ? String(ext.discount) : '0');
    setReviewAdvanceMentioned(ext.advanceMentioned !== null ? String(ext.advanceMentioned) : '0');
    setReviewOfferExpiry(ext.offerExpiryDate || '');
    setReviewDueDate(ext.paymentDueDate || '');
    setReviewTerms(ext.paymentTerms || '');
    setReviewPromises(ext.additionalPromises || '');

    if (Array.isArray(ext.workflowSteps) && ext.workflowSteps.length > 0) {
      setReviewWorkflowSteps(ext.workflowSteps);
      return;
    }

    const fallbackSteps: ExtractedWorkflowStep[] = [];
    const todayIso = getTodayIsoInTimezone(merchant?.timezone);
    const advanceAmt = ext.advanceMentioned ?? 0;
    if (advanceAmt > 0) {
      fallbackSteps.push({
        stepType: 'PAYMENT_ADVANCE',
        title: `Advance payment for ${ext.productName || 'order'}`,
        itemSummary: ext.productName || '',
        scheduledDate: todayIso,
        scheduledTime: '10:00',
        amountRupees: advanceAmt,
        notes: ext.paymentTerms || null,
      });
    }
    if (ext.paymentDueDate) {
      const remaining =
        ext.agreedPrice !== null ? Math.max(0, ext.agreedPrice - advanceAmt) : null;
      fallbackSteps.push({
        stepType: remaining && remaining > 0 ? 'PAYMENT_BALANCE' : 'DELIVERY_HANDOVER',
        title:
          remaining && remaining > 0
            ? `Collect balance & complete ${ext.productName || 'order'}`
            : `Handover ${ext.productName || 'order'}`,
        itemSummary: ext.productName || '',
        scheduledDate: ext.paymentDueDate,
        scheduledTime: '10:00',
        amountRupees: remaining && remaining > 0 ? remaining : null,
        notes: ext.additionalPromises || null,
      });
    }
    setReviewWorkflowSteps(fallbackSteps);
  };

  const handleAddWorkflowStep = () => {
    setReviewWorkflowSteps((prev) => [
      ...prev,
      {
        stepType: 'DELIVERY_HANDOVER',
        title: 'Scheduled Delivery / Handover',
        itemSummary: reviewProductName || '',
        scheduledDate: reviewDueDate || new Date().toISOString().slice(0, 10),
        scheduledTime: '10:00',
        amountRupees: null,
        notes: null,
      },
    ]);
  };

  const updateReviewWorkflowStep = (index: number, patch: Partial<ExtractedWorkflowStep>) => {
    setReviewWorkflowSteps((prev) =>
      prev.map((step, idx) => (idx === index ? { ...step, ...patch } : step)),
    );
  };

  const removeReviewWorkflowStep = (index: number) => {
    setReviewWorkflowSteps((prev) => prev.filter((_, idx) => idx !== index));
  };

  const drawWaveform = (analyser: AnalyserNode) => {
    const canvas = canvasRef.current;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    const timeData = new Uint8Array(analyser.fftSize);

    const renderFrame = () => {
      rafRef.current = window.requestAnimationFrame(renderFrame);
      analyser.getByteTimeDomainData(timeData);
      let sumSq = 0;
      for (let i = 0; i < timeData.length; i++) {
        const norm = (timeData[i] - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, timeData.length));
      if (rms > peakRmsRef.current) peakRmsRef.current = rms;
      if (rms >= 0.015) activeSpeechFramesRef.current += 1;

      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      analyser.getByteFrequencyData(dataArray);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const barCount = 36;
      const step = Math.max(1, Math.floor(bufferLength / barCount));
      const barWidth = (canvas.width - (barCount - 1) * 4) / barCount;

      for (let i = 0; i < barCount; i++) {
        const val = dataArray[i * step] || 0;
        const normalized = Math.max(0.08, val / 255);
        const h = normalized * (canvas.height - 8);
        const x = i * (barWidth + 4);
        const y = (canvas.height - h) / 2;
        ctx.fillStyle = i % 3 === 0 ? '#0F766E' : '#334155';
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, h, 3);
        ctx.fill();
      }
    };
    renderFrame();
  };

  const startRecording = async () => {
    setMicError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicError('Microphone recording is not supported in this browser. You can use a voice note sample or manual entry below.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : 'audio/mp4';

      const recorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
        if (audioCtxRef.current) {
          void audioCtxRef.current.close();
          audioCtxRef.current = null;
        }
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (audioUrl) URL.revokeObjectURL(audioUrl);

        const noSpeechDetected =
          recordedSecondsRef.current < 1 ||
          peakRmsRef.current < 0.012 ||
          activeSpeechFramesRef.current < 3;
        setRecordingSilent(noSpeechDetected);
        if (noSpeechDetected) {
          setMicError(
            'No speech detected in this recording (microphone was silent or too brief). Please speak your customer deal clearly before extracting.',
          );
        }

        setAudioBlob(blob);
        setAudioUrl(URL.createObjectURL(blob));
      };

      // Live Web Audio waveform + speech energy tracking
      peakRmsRef.current = 0;
      activeSpeechFramesRef.current = 0;
      recordedSecondsRef.current = 0;
      setRecordingSilent(false);
      resetReviewForm();

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      drawWaveform(analyser);

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setIsRecording(true);
      setSeconds(0);
      setAudioBlob(null);
      setJobState(null);

      timerRef.current = window.setInterval(() => {
        recordedSecondsRef.current += 1;
        setSeconds((s) => s + 1);
      }, 1000);
    } catch (err: unknown) {
      const e = err as { name?: string; message?: string };
      if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError') {
        setMicError(
          'Microphone permission was denied. Please allow microphone access in your browser bar, or test extraction with one of the multilingual voice samples below.',
        );
      } else if (e.name === 'NotFoundError') {
        setMicError(
          'No microphone device was detected. Connect a microphone or test Gemini extraction using a sample merchant voice note below.',
        );
      } else {
        setMicError(e.message || 'Unable to start recording.');
      }
    }
  };

  const stopRecording = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const deleteRecording = () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioBlob(null);
    setAudioUrl(null);
    setSeconds(0);
    setJobState(null);
    setUploadProgress(0);
    setRecordingSilent(false);
    setMicError(null);
    resetReviewForm();
  };

  const pollExtractionJob = async (jobId: string) => {
    try {
      const res = await apiFetch(`/api/v1/deals/jobs/${encodeURIComponent(jobId)}`);
      const data = (await res.json()) as VoiceJobResponse;
      if (!res.ok) {
        setJobState({
          jobId,
          status: 'FAILED',
          error: (data as unknown as { error?: string }).error || 'Extraction job check failed.',
        });
        return;
      }

      setJobState(data);
      if (data.status === 'PROCESSING') {
        pollTimerRef.current = window.setTimeout(() => void pollExtractionJob(jobId), 900);
      } else if (data.status === 'NEEDS_REVIEW' && data.extraction) {
        populateReviewForm(data.extraction);
        showToast('success', 'Gemini extracted structured deal terms. Please verify before approving.');
      }
    } catch (err: unknown) {
      setJobState({
        jobId,
        status: 'FAILED',
        error: err instanceof Error ? err.message : 'Network error while polling job status.',
      });
    }
  };

  const submitVoiceJob = async (payload: Record<string, unknown>) => {
    setLastPayload(payload);
    setJobState({ jobId: 'uploading', status: 'UPLOADING' });
    setUploadProgress(35);

    try {
      const res = await apiFetch('/api/v1/deals/voice', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setUploadProgress(100);
      const data = (await res.json()) as VoiceJobResponse & { error?: string };
      if (!res.ok) {
        setJobState({
          jobId: 'failed',
          status: 'FAILED',
          error: data.error || 'Voice upload failed.',
        });
        return;
      }

      setJobState(data);
      if (data.deduplicated) {
        showToast('info', `Duplicate upload detected — reused existing extraction job ${data.jobId}.`);
      }

      if (data.status === 'NEEDS_REVIEW' && data.extraction) {
        populateReviewForm(data.extraction);
      } else if (data.status === 'PROCESSING') {
        pollTimerRef.current = window.setTimeout(() => void pollExtractionJob(data.jobId), 800);
      }
    } catch (err: unknown) {
      setJobState({
        jobId: 'failed',
        status: 'FAILED',
        error: err instanceof Error ? err.message : 'Upload interrupted. Please retry.',
      });
    }
  };

  const handleUploadRecordedAudio = async () => {
    if (!audioBlob) return;
    if (recordingSilent) {
      setMicError(
        'Recording contains no detectable speech. Delete it and record again while speaking into your microphone.',
      );
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      void submitVoiceJob({
        audioBase64: base64,
        mimeType: audioBlob.type || 'audio/webm',
        languageHint: language,
      });
    };
    reader.readAsDataURL(audioBlob);
  };

  const handleRunSampleScenario = (scenario: (typeof SAMPLE_VOICE_SCENARIOS)[number]) => {
    setLanguage(scenario.language);
    void submitVoiceJob({
      transcriptOverride: scenario.transcript,
      languageHint: scenario.language,
      idempotencyKey: `sample_${scenario.label.replace(/\W+/g, '_').toLowerCase()}_${Date.now().toString(36).slice(0, 4)}`,
    });
  };

  const handlePersistDeal = async (approveImmediately: boolean) => {
    if (!merchant) return;
    if (!reviewCustomerName.trim() || !reviewProductName.trim()) {
      showToast('error', 'Customer name and product name are required.');
      return;
    }

    const agreedPaise = rupeesToPaise(reviewAgreed || reviewQuoted || '0');
    const quotedPaise = rupeesToPaise(reviewQuoted || reviewAgreed || '0');
    const discountPaise =
      rupeesToPaise(reviewDiscount) || Math.max(0, quotedPaise - agreedPaise);
    const advanceMentionedPaise = rupeesToPaise(reviewAdvanceMentioned);

    if (approveImmediately && agreedPaise <= 0) {
      showToast('error', 'Agreed price must be greater than ₹0 before approving a deal.');
      return;
    }

    setSavingDeal(true);
    try {
      const ext = jobState?.extraction;
      const dealId = await createDealRecord(merchant.id, {
        customerName: reviewCustomerName,
        customerPhone: reviewCustomerPhone,
        productName: reviewProductName,
        quantity: Number.parseInt(reviewQuantity, 10) || 1,
        quotedPaise,
        agreedPaise,
        discountPaise,
        advanceMentionedPaise,
        status: 'NEEDS_REVIEW',
        offerExpiryDate: reviewOfferExpiry,
        paymentDueDate: reviewDueDate,
        paymentTerms: reviewTerms,
        additionalPromises: reviewPromises,
        language: ext?.language || language,
        transcript: ext?.originalTranscript || '',
        confidence: ext?.confidence ?? 0.9,
        missingFields: ext?.missingFields ?? [],
        source: 'VOICE',
        voiceJobId: jobState?.jobId || '',
      });

      if (approveImmediately) {
        // Fetch created deal snapshot shape for approval transition
        const newlyCreatedDeal = {
          id: dealId,
          merchantId: merchant.id,
          ownerUid: merchant.ownerUid,
          customerId: '',
          customerName: reviewCustomerName,
          customerPhone: reviewCustomerPhone,
          productName: reviewProductName,
          quantity: Number.parseInt(reviewQuantity, 10) || 1,
          quotedPaise,
          agreedPaise,
          discountPaise,
          advanceMentionedPaise,
          verifiedPaidPaise: 0,
          outstandingPaise: agreedPaise,
          currency: 'INR' as const,
          status: 'NEEDS_REVIEW' as const,
          offerExpiryDate: reviewOfferExpiry,
          paymentDueDate: reviewDueDate,
          paymentTerms: reviewTerms,
          additionalPromises: reviewPromises,
          language: ext?.language || language,
          transcript: ext?.originalTranscript || '',
          confidence: ext?.confidence ?? 0.9,
          missingFields: ext?.missingFields ?? [],
          source: 'VOICE' as const,
          voiceJobId: jobState?.jobId || '',
          approvedByUid: '',
          version: 1,
        };

        await updateAndApproveDeal(merchant.id, newlyCreatedDeal, customers, {
          customerName: reviewCustomerName,
          customerPhone: reviewCustomerPhone,
          productName: reviewProductName,
          quantity: Number.parseInt(reviewQuantity, 10) || 1,
          quotedPaise,
          agreedPaise,
          discountPaise,
          advanceMentionedPaise,
          offerExpiryDate: reviewOfferExpiry,
          paymentDueDate: reviewDueDate,
          paymentTerms: reviewTerms,
          additionalPromises: reviewPromises,
          nextStatus: 'ACTIVE',
        });

        setJobState((prev) => (prev ? { ...prev, status: 'APPROVED' } : null));
        showToast('success', 'Deal approved and linked to Customer Memory.');
      } else {
        showToast('success', 'Saved deal draft in Needs Review queue.');
      }

      const validSteps = reviewWorkflowSteps.filter((s) => s.title.trim().length > 0);
      if (validSteps.length > 0) {
        try {
          await workflowsApi.createFromDeal({
            dealId,
            customerName: reviewCustomerName.trim(),
            customerPhone: reviewCustomerPhone.trim(),
            steps: validSteps,
          });
          showToast(
            'info',
            `Scheduled ${validSteps.length} business workflow milestone(s) — view in Business Flows & Deals.`,
          );
        } catch (wfErr: unknown) {
          showToast(
            'error',
            wfErr instanceof Error
              ? wfErr.message
              : 'Deal saved, but business workflow milestones could not be scheduled.',
          );
        }
      }

      setSelectedDealId(dealId);
      setActiveNav('deals');
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save deal.');
    } finally {
      setSavingDeal(false);
    }
  };

  const formatTimer = (sec: number) =>
    `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

  const pendingReviewDeals = deals.filter((d) => d.status === 'NEEDS_REVIEW');

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Voice Capture</h1>
          <p className="text-sm text-slate-600 mt-1">
            Record a verbal agreement in English, Hindi, or Kannada to populate deal terms and milestones.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          {(['Auto', 'English', 'Hindi', 'Kannada'] as LanguageOption[]).map((lang) => (
            <button
              key={lang}
              type="button"
              onClick={() => setLanguage(lang)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                language === lang
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {lang}
            </button>
          ))}
        </div>
      </div>

      {/* Main Split: Recorder Panel + Extraction Review */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Tactile Recorder & Samples */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="text-center pt-2">
            <button
              type="button"
              onClick={isRecording ? stopRecording : startRecording}
              aria-label={isRecording ? 'Stop voice recording' : 'Start voice recording'}
              className={`w-24 h-24 rounded-full mx-auto flex items-center justify-center transition-transform active:scale-95 cursor-pointer ${
                isRecording
                  ? 'bg-red-600 hover:bg-red-700 text-white ring-8 ring-red-100'
                  : 'bg-[#0F766E] hover:bg-[#0D655E] text-white ring-8 ring-teal-50'
              }`}
            >
              {isRecording ? <Square className="w-8 h-8 fill-current" /> : <Mic className="w-9 h-9" />}
            </button>

            <div className="mt-4">
              <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {formatTimer(seconds)}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {isRecording
                  ? 'Recording active — tap square to finish'
                  : audioBlob
                    ? 'Recording ready to preview or upload'
                    : 'Tap microphone and speak the customer deal'}
              </p>
            </div>
          </div>

          {/* Live Waveform Canvas */}
          <div className="h-16 bg-slate-50 border border-slate-200 rounded-lg px-3 flex items-center justify-center overflow-hidden">
            {isRecording ? (
              <canvas ref={canvasRef} width={340} height={56} className="w-full h-14" />
            ) : (
              <p className="text-xs text-slate-500 text-center">
                Speak customer name, product/service, quoted vs agreed price, advance, and due/handover dates.
              </p>
            )}
          </div>

          {micError && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 flex items-start gap-2.5 text-xs text-red-700">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{micError}</span>
            </div>
          )}

          {/* Recorded Audio Preview & Upload Actions */}
          {audioUrl && !isRecording && (
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <Volume2 className="w-4 h-4 text-teal-700" />
                <span>Preview Recording</span>
              </div>
              <audio controls src={audioUrl} className="w-full h-10" />
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleUploadRecordedAudio}
                  disabled={
                    recordingSilent ||
                    jobState?.status === 'UPLOADING' ||
                    jobState?.status === 'PROCESSING'
                  }
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#0F172A] hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>Extract Deal with Gemini</span>
                </button>
                <button
                  type="button"
                  onClick={deleteRecording}
                  title="Delete recording"
                  className="p-2.5 text-slate-500 hover:text-red-600 border border-slate-200 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Job Pipeline Status Bar */}
          {jobState && (
            <div className="pt-4 border-t border-slate-100 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500 font-mono">
                  Job: {jobState.jobId === 'uploading' ? 'Uploading...' : jobState.jobId}
                </span>
                <StatusLabel status={jobState.status} />
              </div>

              {(jobState.status === 'UPLOADING' || jobState.status === 'PROCESSING') && (
                <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                  <div
                    className="bg-[#0F766E] h-full transition-all duration-300"
                    style={{ width: jobState.status === 'UPLOADING' ? `${uploadProgress}%` : '78%' }}
                  />
                </div>
              )}

              {jobState.elapsedMs !== undefined && (
                <p className="text-xs text-slate-500 tabular-nums">
                  Processed in {(jobState.elapsedMs / 1000).toFixed(2)}s
                  {jobState.deduplicated ? ' · Matched existing note' : ''}
                </p>
              )}

              {jobState.storageUri && (
                <p className="text-[11px] font-mono text-slate-500 truncate" title={jobState.storageUri}>
                  Saved ({jobState.storageProvider || 'LOCAL_FS'}): {jobState.storageUri}
                </p>
              )}

              {jobState.status === 'FAILED' && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 space-y-2">
                  <p>{jobState.error}</p>
                  {lastPayload && (
                    <button
                      type="button"
                      onClick={() => void submitVoiceJob(lastPayload)}
                      className="inline-flex items-center gap-1.5 font-medium text-red-800 underline cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry extraction
                    </button>
                  )}
                </div>
              )}

              {jobState.status === 'NEEDS_REVIEW' && lastPayload && (
                <button
                  type="button"
                  onClick={() => void submitVoiceJob(lastPayload)}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  Re-run extraction
                </button>
              )}
            </div>
          )}

          {/* Quick Multilingual Scenarios */}
          <div className="pt-4 border-t border-slate-100">
            <p className="text-xs font-medium text-slate-700 mb-2.5">
              Sample voice notes
            </p>
            <div className="space-y-2">
              {SAMPLE_VOICE_SCENARIOS.map((sc) => (
                <button
                  key={sc.label}
                  type="button"
                  disabled={jobState?.status === 'PROCESSING'}
                  onClick={() => handleRunSampleScenario(sc)}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-slate-200 hover:border-teal-600/40 hover:bg-slate-50 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900">{sc.label}</p>
                    <p className="text-xs text-slate-500 truncate mt-0.5">{sc.transcript}</p>
                  </div>
                  <Play className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Structured Extraction Review & Merchant Approval */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-100">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Review Deal Details
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Confirm customer terms and milestones before saving or activating.
              </p>
            </div>
            {jobState?.extraction && (
              <div className="text-right">
                <p className="text-xs text-slate-500">Confidence</p>
                <p
                  className={`font-mono text-sm font-semibold tabular-nums ${
                    jobState.extraction.confidence >= 0.8 ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {Math.round(jobState.extraction.confidence * 100)}%
                </p>
              </div>
            )}
          </div>

          {!jobState?.extraction ? (
            <div className="py-12 text-center">
              <p className="text-sm font-medium text-slate-700">No voice note selected</p>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                Record a note or try a sample on the left to review pricing, due dates, and workflows here.
              </p>
              {pendingReviewDeals.length > 0 && (
                <div className="mt-6 pt-6 border-t border-slate-100 text-left">
                  <p className="text-xs font-semibold text-slate-700 mb-2">
                    Saved Drafts Awaiting Review ({pendingReviewDeals.length})
                  </p>
                  <div className="divide-y divide-slate-100">
                    {pendingReviewDeals.slice(0, 3).map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => {
                          setSelectedDealId(d.id);
                          setActiveNav('deals');
                        }}
                        className="w-full py-2.5 flex items-center justify-between text-left hover:bg-slate-50 px-2 rounded cursor-pointer"
                      >
                        <div>
                          <p className="text-sm font-medium text-slate-900">
                            {d.customerName} · {d.productName}
                          </p>
                          <p className="text-xs text-slate-500">
                            Agreed {formatINR(d.agreedPaise)} · {d.language}
                          </p>
                        </div>
                        <span className="text-xs font-medium text-teal-700">Review</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {/* Verbatim Transcript */}
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                  <span>Note Transcript</span>
                  <span>{jobState.extraction.language}</span>
                </div>
                <p className="text-sm text-slate-800 leading-relaxed">
                  &ldquo;{jobState.extraction.originalTranscript}&rdquo;
                </p>
              </div>

              {/* Warnings & Missing Fields */}
              {(jobState.extraction.warnings.length > 0 ||
                jobState.extraction.missingFields.length > 0) && (
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 space-y-1.5 text-xs text-amber-900">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <ShieldAlert className="w-4 h-4 text-amber-700" />
                    <span>Verification Required</span>
                  </div>
                  {jobState.extraction.missingFields.length > 0 && (
                    <p>
                      Missing fields:{' '}
                      <span className="font-mono">{jobState.extraction.missingFields.join(', ')}</span>
                    </p>
                  )}
                  {jobState.extraction.warnings.map((w, i) => (
                    <p key={i}>• {w}</p>
                  ))}
                </div>
              )}

              {/* Editable Structured Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Customer Name *
                  </label>
                  <input
                    type="text"
                    value={reviewCustomerName}
                    onChange={(e) => setReviewCustomerName(e.target.value)}
                    placeholder="Enter customer name"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Customer Phone
                  </label>
                  <input
                    type="tel"
                    value={reviewCustomerPhone}
                    onChange={(e) => setReviewCustomerPhone(e.target.value)}
                    placeholder="+91 XXXXX XXXXX"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
                  />
                </div>
                <div className="sm:col-span-1">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Product / Item *
                  </label>
                  <input
                    type="text"
                    value={reviewProductName}
                    onChange={(e) => setReviewProductName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Quantity</label>
                  <input
                    type="number"
                    min={1}
                    value={reviewQuantity}
                    onChange={(e) => setReviewQuantity(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
                  />
                </div>
              </div>

              {/* Financial Distinction Block */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Quoted (₹)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={reviewQuoted}
                    onChange={(e) => setReviewQuoted(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-900 mb-1">
                    Agreed Final (₹) *
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={reviewAgreed}
                    onChange={(e) => setReviewAgreed(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-teal-600 rounded-lg bg-teal-50/30"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Discount (₹)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={reviewDiscount}
                    onChange={(e) => setReviewDiscount(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-amber-800 mb-1">
                    Advance Mentioned (₹)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={reviewAdvanceMentioned}
                    onChange={(e) => setReviewAdvanceMentioned(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-amber-300 rounded-lg"
                  />
                </div>
              </div>

              <p className="text-xs text-slate-500">
                Advance mentioned ({formatINR(rupeesToPaise(reviewAdvanceMentioned))}) is saved as reference; paid balance updates upon payment confirmation.
              </p>

              {/* Dates & Promises */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Offer Expiry Date
                  </label>
                  <input
                    type="date"
                    value={reviewOfferExpiry}
                    onChange={(e) => setReviewOfferExpiry(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Payment Due Date
                  </label>
                  <input
                    type="date"
                    value={reviewDueDate}
                    onChange={(e) => setReviewDueDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Payment Terms
                  </label>
                  <input
                    type="text"
                    value={reviewTerms}
                    onChange={(e) => setReviewTerms(e.target.value)}
                    placeholder="e.g., Balance via UPI before delivery"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Additional Promises
                  </label>
                  <input
                    type="text"
                    value={reviewPromises}
                    onChange={(e) => setReviewPromises(e.target.value)}
                    placeholder="Customer commitments to remember"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {/* Scheduled Business Workflow Milestones */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                      <CalendarClock className="w-3.5 h-3.5 text-[#0F766E]" />
                      <span>Scheduled Business Workflow ({reviewWorkflowSteps.length} step{reviewWorkflowSteps.length === 1 ? '' : 's'})</span>
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Staged handovers, advance receipts, and balance dates become tracked workflow reminders automatically.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddWorkflowStep}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Milestone</span>
                  </button>
                </div>

                {reviewWorkflowSteps.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">
                    No multi-stage milestones extracted yet. Click &ldquo;Add Milestone&rdquo; to schedule staged deliveries or advance steps.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {reviewWorkflowSteps.map((step, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                      >
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            Step {idx + 1} Type
                          </label>
                          <select
                            value={step.stepType}
                            onChange={(e) =>
                              updateReviewWorkflowStep(idx, {
                                stepType: e.target.value as WorkflowStepType,
                              })
                            }
                            className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                          >
                            <option value="PAYMENT_ADVANCE">Advance Payment</option>
                            <option value="DELIVERY_HANDOVER">Handover / Delivery</option>
                            <option value="PAYMENT_BALANCE">Balance Payment</option>
                            <option value="FOLLOW_UP">Follow-up</option>
                            <option value="OTHER">Other</option>
                          </select>
                        </div>
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            Action / Item
                          </label>
                          <input
                            type="text"
                            value={step.title}
                            onChange={(e) =>
                              updateReviewWorkflowStep(idx, { title: e.target.value })
                            }
                            placeholder="e.g., Handover 3-seater sofa"
                            className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            Date
                          </label>
                          <input
                            type="date"
                            value={step.scheduledDate || ''}
                            onChange={(e) =>
                              updateReviewWorkflowStep(idx, {
                                scheduledDate: e.target.value || null,
                              })
                            }
                            className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            Time
                          </label>
                          <input
                            type="time"
                            value={step.scheduledTime || ''}
                            onChange={(e) =>
                              updateReviewWorkflowStep(idx, {
                                scheduledTime: e.target.value || null,
                              })
                            }
                            className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            Amount (₹)
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={step.amountRupees ?? ''}
                            onChange={(e) =>
                              updateReviewWorkflowStep(idx, {
                                amountRupees: e.target.value ? Number(e.target.value) : null,
                              })
                            }
                            placeholder="Optional"
                            className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
                          />
                        </div>
                        <div className="sm:col-span-1 flex justify-end">
                          <button
                            type="button"
                            onClick={() => removeReviewWorkflowStep(idx)}
                            className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer"
                            title="Remove milestone"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3">
                <button
                  type="button"
                  disabled={savingDeal}
                  onClick={() => void handlePersistDeal(false)}
                  className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
                >
                  Save as Draft
                </button>
                <button
                  type="button"
                  disabled={savingDeal}
                  onClick={() => void handlePersistDeal(true)}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{savingDeal ? 'Saving...' : 'Approve & Activate Deal'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
