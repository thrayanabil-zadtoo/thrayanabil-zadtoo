import React, { useState } from 'react';
import {
  UserCheck,
  Shield,
  Send,
  Zap,
  PlayCircle,
  Menu,
  X,
  Home,
  Radio,
  Flame,
  Cpu,
  Crown,
  Info,
  PhoneCall,
  LogIn,
  LogOut
} from 'lucide-react';

export type ZadtooTabKey =
  | 'home'
  | 'signals'
  | 'news'
  | 'autotrade'
  | 'ten_seconds_robot'
  | 'tutorials'
  | 'memberships'
  | 'admin'
  | 'telegram_bot';

interface ZadtooNavbarProps {
  activeTab: ZadtooTabKey;
  setActiveTab: (tab: ZadtooTabKey) => void;
  isAdmin: boolean;
  googleUser?: { email: string; displayName: string; photoURL?: string } | null;
  onOpenLogin: () => void;
  onOpenMemberPortal?: () => void;
  onGoogleLogout?: () => void;
  onOpenAbout?: () => void;
  onOpenContact?: () => void;
  telegramLink?: string;
}

export const ZadtooLogo: React.FC<{ size?: 'sm' | 'md' | 'lg'; light?: boolean }> = ({ size = 'md' }) => {
  const iconH = size === 'sm' ? 'h-5' : size === 'lg' ? 'h-8' : 'h-6';
  const textS = size === 'sm' ? 'text-lg' : size === 'lg' ? 'text-2xl' : 'text-xl';
  return (
    <div className="flex items-center gap-2 select-none">
      {/* 3-bar green/cyan chart logo */}
      <div className={`flex items-end gap-1 ${iconH}`}>
        <span className="w-1.5 h-3.5 bg-emerald-500 rounded-sm" />
        <span className="w-1.5 h-5 bg-emerald-600 rounded-sm" />
        <span className="w-1.5 h-6 bg-teal-400 rounded-sm" />
      </div>
      <span className={`font-black tracking-tight ${textS} text-slate-900`}>
        ZAD <span className="text-emerald-600">FX</span>
      </span>
    </div>
  );
};

export const ZadtooNavbar: React.FC<ZadtooNavbarProps> = ({
  activeTab,
  setActiveTab,
  isAdmin,
  googleUser = null,
  onOpenLogin,
  onOpenMemberPortal,
  onGoogleLogout,
  onOpenAbout,
  onOpenContact
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const selectMobileTab = (tab: ZadtooTabKey) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80 shadow-xs">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 h-16 sm:h-18 flex items-center justify-between gap-2">
        {/* Right/Start Cluster: 3-line Hamburger Button on Mobile + Brand Logo */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label={mobileMenuOpen ? 'إغلاق القائمة' : 'فتح القائمة'}
            aria-expanded={mobileMenuOpen}
            className="md:hidden inline-flex items-center justify-center w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 active:bg-slate-200 text-slate-800 transition-colors cursor-pointer"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>

          <div
            onClick={() => selectMobileTab('home')}
            className="cursor-pointer transition-transform hover:scale-105 active:scale-95"
          >
            <ZadtooLogo size="md" />
          </div>
        </div>

        {/* Desktop Navigation Links */}
        <nav className="hidden md:flex items-center gap-1 lg:gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className={`px-3 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'home'
                ? 'text-emerald-700 bg-emerald-50 font-extrabold'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            الرئيسية
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('signals')}
            className={`px-3 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              activeTab === 'signals'
                ? 'text-emerald-700 bg-emerald-50 font-extrabold'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <span>الإشارات</span>
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('news')}
            className={`px-2.5 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              activeTab === 'news'
                ? 'text-rose-700 bg-rose-50 font-extrabold shadow-xs'
                : 'text-slate-600 hover:text-rose-600 hover:bg-rose-50/50'
            }`}
          >
            <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
            <span>الأخبار العاجلة</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('autotrade')}
            className={`px-2.5 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'autotrade'
                ? 'text-emerald-700 bg-emerald-50 font-extrabold'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            التداول الآلي
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('ten_seconds_robot')}
            className={`px-2.5 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0 ${
              activeTab === 'ten_seconds_robot'
                ? 'text-amber-800 bg-amber-100/90 font-extrabold shadow-xs'
                : 'text-amber-700 hover:text-amber-900 hover:bg-amber-50'
            }`}
          >
            <Zap className="w-3.5 h-3.5 text-amber-500" />
            <span>روبوت العشر ثواني</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('tutorials')}
            className={`px-2.5 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              activeTab === 'tutorials'
                ? 'text-sky-700 bg-sky-50 font-extrabold shadow-xs'
                : 'text-slate-700 hover:text-sky-700 hover:bg-sky-50/60'
            }`}
          >
            <PlayCircle className="w-3.5 h-3.5 text-sky-600" />
            <span>فيديوهات وشروحات</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('memberships')}
            className={`px-2.5 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'memberships'
                ? 'text-emerald-700 bg-emerald-50 font-extrabold'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            العضويات
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('telegram_bot')}
              className={`px-2.5 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0 ${
                activeTab === 'telegram_bot'
                  ? 'text-indigo-700 bg-indigo-50 font-extrabold shadow-xs'
                  : 'text-slate-600 hover:text-indigo-600 hover:bg-indigo-50/60'
              }`}
            >
              <Send className="w-3.5 h-3.5 text-indigo-500" />
              <span>بوت التليجرام</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenAbout}
            className="px-2.5 py-2 text-sm font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            من نحن
          </button>

          <button
            type="button"
            onClick={onOpenContact}
            className="px-2.5 py-2 text-sm font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            تواصل معنا
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('admin')}
              className={`px-2.5 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0 ${
                activeTab === 'admin'
                  ? 'text-sky-700 bg-sky-50 font-extrabold'
                  : 'text-sky-600 hover:text-sky-800 hover:bg-sky-50'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>لوحة التحكم</span>
            </button>
          )}
        </nav>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {isAdmin ? (
            <button
              type="button"
              onClick={() => selectMobileTab('admin')}
              className="px-3 py-2 text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg border border-slate-300 transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
              <span className="hidden sm:inline">مدير النظام</span>
              <span className="sm:hidden">الإدارة</span>
            </button>
          ) : googleUser ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => (onOpenMemberPortal ? onOpenMemberPortal() : onOpenLogin())}
                title={googleUser.email}
                className="px-2.5 py-1.5 text-xs font-bold text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 max-w-[165px]"
              >
                {googleUser.photoURL ? (
                  <img
                    src={googleUser.photoURL}
                    alt={googleUser.displayName}
                    referrerPolicy="no-referrer"
                    className="w-5 h-5 rounded-full object-cover shrink-0 border border-emerald-400"
                  />
                ) : (
                  <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[10px] font-black flex items-center justify-center shrink-0">
                    {(googleUser.displayName || googleUser.email || 'G').slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="truncate">{googleUser.displayName || googleUser.email}</span>
              </button>
              {onGoogleLogout && (
                <button
                  type="button"
                  onClick={onGoogleLogout}
                  title="تسجيل الخروج"
                  className="p-2 text-slate-500 hover:text-rose-600 bg-white hover:bg-rose-50 border border-slate-200 rounded-lg transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenLogin}
              className="px-3 sm:px-4 py-2 text-xs sm:text-sm font-bold text-slate-700 hover:text-slate-900 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors cursor-pointer shadow-2xs flex items-center gap-1.5"
            >
              <LogIn className="w-3.5 h-3.5 text-emerald-600" />
              <span>دخول</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => selectMobileTab('memberships')}
            className="px-3.5 sm:px-5 py-2 text-xs sm:text-sm font-extrabold text-white bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 rounded-lg transition-all cursor-pointer shadow-sm"
          >
            اشترك الآن
          </button>
        </div>
      </div>

      {/* Mobile Hamburger Slide-Down Drawer (3-line Menu) */}
      {mobileMenuOpen && (
        <div className="md:hidden border-t border-slate-200 bg-white shadow-xl max-h-[82vh] overflow-y-auto" dir="rtl">
          <div className="px-4 py-3 space-y-1.5">
            <button
              type="button"
              onClick={() => selectMobileTab('home')}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center gap-3 transition-colors cursor-pointer ${
                activeTab === 'home' ? 'bg-emerald-50 text-emerald-700 font-extrabold' : 'text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Home className="w-4 h-4 shrink-0" />
              <span>الرئيسية</span>
            </button>

            <button
              type="button"
              onClick={() => selectMobileTab('signals')}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center justify-between transition-colors cursor-pointer ${
                activeTab === 'signals' ? 'bg-emerald-50 text-emerald-700 font-extrabold' : 'text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-3">
                <Radio className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>الإشارات</span>
              </span>
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            </button>

            <button
              type="button"
              onClick={() => selectMobileTab('news')}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center justify-between transition-colors cursor-pointer ${
                activeTab === 'news' ? 'bg-rose-50 text-rose-700 font-extrabold' : 'text-slate-700 hover:bg-rose-50/60'
              }`}
            >
              <span className="flex items-center gap-3">
                <Flame className="w-4 h-4 shrink-0 text-rose-500" />
                <span>الأخبار العاجلة</span>
              </span>
              <span className="w-2 h-2 rounded-full bg-rose-500" />
            </button>

            <button
              type="button"
              onClick={() => selectMobileTab('autotrade')}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center gap-3 transition-colors cursor-pointer ${
                activeTab === 'autotrade' ? 'bg-emerald-50 text-emerald-700 font-extrabold' : 'text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Cpu className="w-4 h-4 shrink-0 text-slate-600" />
              <span>التداول الآلي</span>
            </button>

            <button
              type="button"
              onClick={() => selectMobileTab('ten_seconds_robot')}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center gap-3 transition-colors cursor-pointer ${
                activeTab === 'ten_seconds_robot' ? 'bg-amber-50 text-amber-800 font-extrabold' : 'text-amber-700 hover:bg-amber-50/70'
              }`}
            >
              <Zap className="w-4 h-4 shrink-0 text-amber-500" />
              <span>روبوت العشر ثواني</span>
            </button>

            <button
              type="button"
              onClick={() => selectMobileTab('tutorials')}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center gap-3 transition-colors cursor-pointer ${
                activeTab === 'tutorials' ? 'bg-sky-50 text-sky-700 font-extrabold' : 'text-slate-700 hover:bg-sky-50/70'
              }`}
            >
              <PlayCircle className="w-4 h-4 shrink-0 text-sky-600" />
              <span>فيديوهات وشروحات</span>
            </button>

            <button
              type="button"
              onClick={() => selectMobileTab('memberships')}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center gap-3 transition-colors cursor-pointer ${
                activeTab === 'memberships' ? 'bg-emerald-50 text-emerald-700 font-extrabold' : 'text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Crown className="w-4 h-4 shrink-0 text-amber-500" />
              <span>العضويات والاشتراكات</span>
            </button>

            <div className="border-t border-slate-100 my-2 pt-2 space-y-1.5">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (onOpenAbout) onOpenAbout();
                }}
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-3 cursor-pointer"
              >
                <Info className="w-4 h-4 shrink-0 text-slate-500" />
                <span>من نحن</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (onOpenContact) onOpenContact();
                }}
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-3 cursor-pointer"
              >
                <PhoneCall className="w-4 h-4 shrink-0 text-slate-500" />
                <span>تواصل معنا</span>
              </button>
            </div>

            {isAdmin && (
              <div className="border-t border-slate-100 my-2 pt-2 space-y-1.5">
                <button
                  type="button"
                  onClick={() => selectMobileTab('telegram_bot')}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center gap-3 cursor-pointer ${
                    activeTab === 'telegram_bot' ? 'bg-indigo-50 text-indigo-700 font-extrabold' : 'text-indigo-700 hover:bg-indigo-50/70'
                  }`}
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span>بوت التليجرام (مشرف)</span>
                </button>
                <button
                  type="button"
                  onClick={() => selectMobileTab('admin')}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold flex items-center gap-3 cursor-pointer ${
                    activeTab === 'admin' ? 'bg-sky-50 text-sky-700 font-extrabold' : 'text-sky-700 hover:bg-sky-50/70'
                  }`}
                >
                  <Shield className="w-4 h-4 shrink-0" />
                  <span>لوحة التحكم والإدارة</span>
                </button>
              </div>
            )}

            {!isAdmin && (
              <div className="border-t border-slate-100 pt-2 space-y-1.5">
                {googleUser ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        if (onOpenMemberPortal) onOpenMemberPortal();
                        else onOpenLogin();
                      }}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl text-sm font-bold text-slate-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <UserCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span className="truncate">{googleUser.displayName || googleUser.email}</span>
                      </span>
                      <span className="text-[11px] text-emerald-700 font-extrabold shrink-0">حسابي VIP</span>
                    </button>
                    {onGoogleLogout && (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          onGoogleLogout();
                        }}
                        className="w-full min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>تسجيل الخروج ({googleUser.email})</span>
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onOpenLogin();
                    }}
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <LogIn className="w-4 h-4 text-emerald-600" />
                    <span>تسجيل الدخول عبر Google / الحساب</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
};
