import React, { useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { Film, Sparkles, Wand2 } from 'lucide-react';
import { ASSET_IMAGES } from '../data/presets';

interface WelcomeScreenProps {
  onContinueAsGuest: () => void;
}

/**
 * First-launch screen. Only "Continue as guest" is offered: there is no account system yet,
 * so no sign-in buttons are shown that would not work.
 */
export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({ onContinueAsGuest }) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    buttonRef.current?.focus();
  }, []);

  const points = [
    { icon: Film, text: 'Cut, trim and arrange clips on a multi-track timeline' },
    { icon: Sparkles, text: 'Anime effects, filters, transitions and animated text' },
    { icon: Wand2, text: 'Exports that match your project length exactly' },
  ];

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-[60] bg-[#08070d] text-[#f4f1ff] flex flex-col overflow-y-auto"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-96 bg-gradient-to-b from-violet-700/35 via-violet-900/10 to-transparent" />
      <div className="relative flex-1 max-w-md w-full mx-auto px-6 pt-[max(3rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] flex flex-col">
        <div className="flex-1 flex flex-col items-center justify-center text-center gap-5">
          <img src={ASSET_IMAGES.logo} alt="" referrerPolicy="no-referrer" className="w-20 h-20 rounded-[22px] object-cover shadow-[0_14px_40px_rgba(124,58,237,0.45)]" />
          <div className="space-y-2">
            <h1 id="welcome-title" className="font-display text-3xl font-bold text-white">
              Edit EasyGame
            </h1>
            <p className="text-[14px] text-[#c7bfe3]">Edit gaming and anime videos right on your phone.</p>
          </div>
          <ul className="w-full space-y-2.5 text-left mt-2">
            {points.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 rounded-2xl bg-white/[0.05] border border-white/[0.07] px-3.5 py-3">
                <span className="w-9 h-9 shrink-0 rounded-xl bg-violet-600/25 flex items-center justify-center">
                  <Icon className="w-4.5 h-4.5 text-violet-200" />
                </span>
                <span className="text-[13px] text-[#e7e1fb]">{text}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-3 pt-6">
          <button
            ref={buttonRef}
            type="button"
            onClick={onContinueAsGuest}
            className="w-full min-h-[52px] rounded-2xl bg-gradient-to-r from-violet-500 to-fuchsia-600 text-white text-[15px] font-bold shadow-[0_12px_30px_rgba(124,58,237,0.4)] active:scale-[0.99] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            Continue as guest
          </button>
          <p className="text-center text-[11.5px] text-[#8f86ad] leading-relaxed">
            No account needed. Your projects stay on this device. Sign-in and cloud backup are not available yet.
          </p>
        </div>
      </div>
    </motion.div>
  );
};
