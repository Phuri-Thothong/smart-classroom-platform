import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import en from '../locales/en';
import th from '../locales/th';

const DICTIONARIES = { en, th };
const LanguageContext = createContext(null);

function resolveKey(obj, path) {
  return path.split('.').reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), obj);
}

export function LanguageProvider({ children }) {
  const [lang, setLang] = useState(() => {
    const saved = localStorage.getItem('smartclass_lang');
    return saved === 'th' || saved === 'en' ? saved : 'en';
  });

  useEffect(() => {
    localStorage.setItem('smartclass_lang', lang);
    document.documentElement.lang = lang;
  }, [lang]);

  const toggleLang = useCallback(() => {
    setLang(prev => (prev === 'en' ? 'th' : 'en'));
  }, []);

  const t = useCallback((key, params = {}) => {
    const currentDict = DICTIONARIES[lang] || en;
    let template = resolveKey(currentDict, key);
    if (template === undefined) {
      template = resolveKey(en, key);
    }
    if (typeof template !== 'string') return key;

    return template.replace(/\{\{(\w+)\}\}/g, (_, paramKey) =>
      params[paramKey] !== undefined ? String(params[paramKey]) : ''
    );
  }, [lang]);

  return (
    <LanguageContext.Provider value={{ lang, setLang, toggleLang, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
}
