/* eslint-disable @next/next/no-img-element */
import { getAsset } from "@uipath/uipath-typescript";

const logoSrc = getAsset("./uipath-logo-white.svg");

export function Logo({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <img
        src={logoSrc}
        alt="UiPath"
        className="h-8 w-auto sm:h-9"
      />
      <div className="hidden h-7 w-px bg-white/25 md:block" />
      <div className="hidden leading-tight md:block">
        <div className="text-[15px] font-semibold text-white">
          Agentify Delivery lifecycle
        </div>
        <div className="text-[10px] uppercase tracking-[0.18em] text-uipath-orange">
          Delivery Framework
        </div>
      </div>
    </div>
  );
}
