export function Wordmark({ scrolled = false, icon }: { scrolled?: boolean; icon?: string }) {
  return (
    <>
      <img
        src={icon ?? "/favicon.png"}
        srcSet={icon ? undefined : "/favicon.png 2x, /apple-touch-icon.png 3x"}
        width={30}
        height={30}
        alt=""
        className={`shrink-0 rounded-[4px] transition-all duration-200 motion-reduce:transition-none ${
          scrolled ? "h-[20px] w-[20px]" : "h-[24px] w-[24px] sm:h-[30px] sm:w-[30px]"
        }`}
      />
      <span className="relative inline-flex items-center">
        <span
          className={`pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 whitespace-nowrap pb-[4px] pl-[0.3em] text-[10px] font-bold leading-none tracking-[0.32em] text-[#58605A] transition-opacity duration-200 motion-reduce:transition-none sm:text-[11px] ${
            scrolled ? "opacity-0" : "opacity-100"
          }`}
        >
          だけんぶ
        </span>
        {/* On a narrow resize the desktop font would briefly push the nav off-screen. */}
        <span
          className={`pl-[0.12em] font-black leading-none tracking-[0.12em] transition-all duration-200 motion-reduce:transition-none max-[22.5rem]:transition-none ${
            scrolled ? "text-xl" : "text-2xl sm:text-3xl"
          }`}
        >
          打鍵部
        </span>
      </span>
    </>
  );
}
