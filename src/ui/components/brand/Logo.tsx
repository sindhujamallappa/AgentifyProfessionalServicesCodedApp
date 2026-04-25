/* eslint-disable @next/next/no-img-element */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <img
        src="/uipath-logo-white.svg"
        alt="UiPath"
        className="h-7 w-auto"
      />
      <div className="hidden sm:block h-6 w-px bg-white/25" />
      <div className="leading-tight">
        <div className="text-sm font-semibold text-white">
          Agentify Professional Services
        </div>
        <div className="text-[10px] uppercase tracking-[0.18em] text-uipath-orange">
          Delivery Framework
        </div>
      </div>
    </div>
  );
}
