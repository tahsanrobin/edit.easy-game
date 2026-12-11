import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  Play,
  RefreshCw,
  Smartphone,
  Video,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import {
  probeDeviceCompatibility,
  runLiveExportSelfTest,
  type DeviceCompatibilityReport,
  type LiveSelfTestResult,
  type TestableResolution,
} from '../services/deviceCompatibility';

interface DeviceCompatibilityModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const StatusBadge: React.FC<{ ok: boolean; labelOk?: string; labelNo?: string }> = ({
  ok,
  labelOk = 'Supported',
  labelNo = 'Unavailable',
}) => (
  <span
    className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
      ok ? 'text-emerald-400' : 'text-rose-400'
    }`}
  >
    {ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
    <span>{ok ? labelOk : labelNo}</span>
  </span>
);

export const DeviceCompatibilityModal: React.FC<DeviceCompatibilityModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [report, setReport] = useState<DeviceCompatibilityReport | null>(null);
  const [testingRes, setTestingRes] = useState<TestableResolution | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<TestableResolution, LiveSelfTestResult>>
  >({});

  const refreshProbe = async () => {
    const r = await probeDeviceCompatibility();
    setReport(r);
  };

  useEffect(() => {
    if (isOpen) {
      refreshProbe();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleRunTest = async (res: TestableResolution) => {
    setTestingRes(res);
    const result = await runLiveExportSelfTest(res);
    setTestResults((prev) => ({ ...prev, [res]: result }));
    setTestingRes(null);
  };

  const maxTestedRes: TestableResolution | null = (['1080p', '720p', '480p'] as TestableResolution[]).find(
    (r) => testResults[r]?.success
  ) ?? null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 pt-[var(--app-safe-top)] pb-[var(--app-safe-bottom)] sm:p-4">
      <div className="w-full sm:max-w-lg max-h-[92dvh] overflow-y-auto studio-scroll rounded-t-3xl sm:rounded-3xl bg-[#110d1c] border border-white/12 p-5 sm:p-6 space-y-4 shadow-[0_0_50px_rgba(139,92,246,0.28)]">
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-violet-600/20 border border-violet-500/40 flex items-center justify-center text-violet-300 shrink-0">
              <Smartphone className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-base font-bold text-white truncate">
                Device Compatibility Test
              </h2>
              <p className="text-xs text-[#8f86ad] truncate">
                {report ? report.userAgentLabel : 'Probing browser APIs...'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              aria-label="Re-scan browser capabilities"
              onClick={refreshProbe}
              className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-[#9d94ba] hover:text-white hover:bg-white/6"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Close compatibility panel"
              onClick={onClose}
              className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-[#9d94ba] hover:text-white hover:bg-white/6"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {!report ? (
          <div className="py-8 text-center text-xs text-[#8f86ad]">
            Checking browser capabilities...
          </div>
        ) : (
          <div className="space-y-3.5">
            {/* 1. Browser Support */}
            <section className="rounded-2xl bg-[#08070d] border border-white/8 p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Cpu className="w-3.5 h-3.5 text-violet-400" />
                <span>Browser Support</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#9d94ba]">Canvas 2D</span>
                  <StatusBadge ok={report.canvas2d} labelOk="Yes" labelNo="No" />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#9d94ba]">captureStream</span>
                  <StatusBadge ok={report.captureStream} labelOk="Yes" labelNo="No" />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#9d94ba]">Web Audio</span>
                  <StatusBadge ok={report.webAudio} labelOk="Yes" labelNo="No" />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#9d94ba]">Wake Lock</span>
                  <StatusBadge ok={report.wakeLock} labelOk="Yes" labelNo="Optional" />
                </div>
              </div>
            </section>

            {/* 2. MediaRecorder Support & Format Verification */}
            <section className="rounded-2xl bg-[#08070d] border border-white/8 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                  <Video className="w-3.5 h-3.5 text-violet-400" />
                  <span>MediaRecorder Support</span>
                </div>
                <StatusBadge ok={report.recommendedExportFormat.supported} />
              </div>
              <div className="text-xs text-[#b5add1] flex items-center justify-between gap-2">
                <span>Selected Profile</span>
                <span className="font-mono-tabular text-violet-300 font-semibold">
                  {report.recommendedExportFormat.label}
                </span>
              </div>
              <div className="flex items-center gap-4 text-[11px] pt-0.5">
                <span className={report.mp4ExportSupported ? 'text-emerald-400' : 'text-[#8f86ad]'}>
                  MP4 Record: {report.mp4ExportSupported ? 'Supported' : 'Not advertised'}
                </span>
                <span className={report.webmExportSupported ? 'text-emerald-400' : 'text-[#8f86ad]'}>
                  WebM Record: {report.webmExportSupported ? 'Supported' : 'Not advertised'}
                </span>
              </div>
            </section>

            {/* 3. Video Codec Support */}
            <section className="rounded-2xl bg-[#08070d] border border-white/8 p-3.5 space-y-2">
              <div className="text-xs font-semibold text-white">Video Codec Support</div>
              <div className="space-y-1.5">
                {report.videoCodecs.map((c) => (
                  <div
                    key={c.label}
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="text-[#c7bfe3] truncate">{c.label}</span>
                    <div className="flex items-center gap-2.5 shrink-0 font-mono-tabular">
                      <span
                        className={
                          c.playback === 'supported'
                            ? 'text-emerald-400'
                            : c.playback === 'maybe'
                              ? 'text-amber-300'
                              : 'text-rose-400'
                        }
                      >
                        Play: {c.playback}
                      </span>
                      <span className={c.recording ? 'text-violet-300' : 'text-[#6f668c]'}>
                        Rec: {c.recording ? 'Yes' : 'No'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* 4. Audio Codec Support */}
            <section className="rounded-2xl bg-[#08070d] border border-white/8 p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Volume2 className="w-3.5 h-3.5 text-violet-400" />
                <span>Audio Codec Support</span>
              </div>
              <div className="space-y-1.5">
                {report.audioCodecs.map((c) => (
                  <div
                    key={c.label}
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="text-[#c7bfe3] truncate">{c.label}</span>
                    <div className="flex items-center gap-2.5 shrink-0 font-mono-tabular">
                      <span
                        className={
                          c.playback === 'supported'
                            ? 'text-emerald-400'
                            : c.playback === 'maybe'
                              ? 'text-amber-300'
                              : 'text-rose-400'
                        }
                      >
                        Play: {c.playback}
                      </span>
                      <span className={c.recording ? 'text-violet-300' : 'text-[#6f668c]'}>
                        Rec: {c.recording ? 'Yes' : 'No'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* 5. Maximum Tested Export Resolution (Live Device Self-Test) */}
            <section className="rounded-2xl bg-[#08070d] border border-violet-500/30 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">
                  Maximum Tested Export Resolution
                </span>
                <span className="text-xs font-mono-tabular font-semibold text-violet-300">
                  {maxTestedRes ? `${maxTestedRes} Verified` : 'Not tested yet'}
                </span>
              </div>
              <p className="text-[11px] text-[#8f86ad]">
                Run a quick 250ms live MediaRecorder test directly on this browser to verify real export resolution support:
              </p>

              <div className="grid grid-cols-3 gap-2">
                {(['480p', '720p', '1080p'] as TestableResolution[]).map((res) => {
                  const r = testResults[res];
                  const isBusy = testingRes === res;
                  return (
                    <button
                      key={res}
                      type="button"
                      disabled={testingRes !== null}
                      onClick={() => handleRunTest(res)}
                      className={`min-h-[46px] px-2 py-1.5 rounded-xl border text-center transition-colors flex flex-col items-center justify-center gap-0.5 ${
                        r?.success
                          ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                          : r && !r.success
                            ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                            : 'bg-[#141022] border-white/10 hover:border-violet-500/50 text-[#d8d0f2]'
                      }`}
                    >
                      <span className="text-xs font-bold flex items-center gap-1">
                        <Play className="w-2.5 h-2.5 fill-current" />
                        {isBusy ? 'Testing...' : `Test ${res}`}
                      </span>
                      <span className="text-[10px] font-mono-tabular opacity-85">
                        {r
                          ? r.success
                            ? `${Math.max(1, Math.round(r.bytesProduced / 1024))} KB`
                            : 'Failed'
                          : 'Tap to verify'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {Object.values(testResults).some((x) => x && !x.success && x.error) && (
                <div className="text-[11px] text-rose-300">
                  {Object.values(testResults)
                    .filter((x): x is LiveSelfTestResult => Boolean(x && !x.success && x.error))
                    .map((x) => `${x.resolution}: ${x.error}`)
                    .join(' · ')}
                </div>
              )}
            </section>

            {/* 6. Storage Availability */}
            <section className="rounded-2xl bg-[#08070d] border border-white/8 p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <HardDrive className="w-3.5 h-3.5 text-violet-400" />
                <span>Storage Availability</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#9d94ba]">localStorage</span>
                  <StatusBadge ok={report.storage.localStorageAvailable} labelOk="Ready" labelNo="Blocked" />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#9d94ba]">IndexedDB</span>
                  <StatusBadge ok={report.storage.indexedDbAvailable} labelOk="Ready" labelNo="Unavailable" />
                </div>
              </div>
              <div className="text-[11px] text-[#b5add1] flex items-center justify-between gap-2 pt-0.5 font-mono-tabular">
                <span>Browser Storage Quota</span>
                <span className="text-violet-300">
                  {report.storage.supported && report.storage.availableMb !== null
                    ? `${report.storage.availableMb} MB free (${report.storage.usageMb ?? 0}/${report.storage.quotaMb ?? 0} MB)`
                    : 'Not exposed by browser'}
                </span>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
