/* «Ещё»: профиль, разделы журнала, настройки, о приложении. */
import { html, useApp, useData, useState, useEffect, todayYmd } from '../core.js';
import { Page, List, Row } from '../kit.js';
import { t, fmtNum } from '../../i18n/index.js';
import { cmToFtIn } from '../../domain/units.js';
import { ageOn } from './profile.js';
import { APP_VERSION } from '../../version.js';

function heightText(p) {
  if (!p.heightCm) return null;
  if (p.units.length === 'in') { const x = cmToFtIn(p.heightCm); return x.ft + ' ' + t('unit.ft') + ' ' + x.inch + ' ' + t('unit.in'); }
  return fmtNum(p.heightCm) + ' ' + t('unit.cm');
}

export function More() {
  const { repos } = useApp();
  useData(['profile', 'macroPrograms']);
  const p = repos.profile.get();
  const age = ageOn(p.birthDate, todayYmd());
  const bits = [p.sex === 'male' ? t('profile.sex.male') : p.sex === 'female' ? t('profile.sex.female') : null, age != null ? t('profile.age', { count: age }) : null, heightText(p)].filter(Boolean);

  return html`<${Page} title=${t('nav.more')}>
    <${List}>
      <${Row} icon="user" color="#5856D6" label=${p.name || t('profile.title')} sub=${bits.length ? bits.join(' · ') : t('more.profile.empty')} href="/more/profile"/>
    <//>
    <${List} title=${t('more.goals')}>
      <${Row} icon="target" color="var(--k-plan)" label=${t('goal.title')} sub=${t('more.goal.sub')} href="/more/goal"/>
      <${Row} icon="flame" color="var(--k-burn)" label=${t('tdee.title')} sub=${t('more.tdee.sub')} href="/more/expenditure"/>
      <${Row} icon="cal" color="var(--k-plan)" label=${t('ci.title')} sub=${t('more.checkin.sub')} href="/more/checkin-settings"/>
      <${Row} icon="heart" color="var(--k-food)" label=${t('micro.title')} sub=${t('more.micro.sub')} href="/more/micro"/>
    <//>
    <${List} title=${t('more.journal')}>
      <${Row} icon="cal" color="var(--k-cal)" label=${t('more.history')} sub=${t('more.history.sub')} href="/more/history"/>
      <${Row} icon="list" color="var(--k-cal)" label=${t('food.days')} sub=${t('more.days.sub')} href="/food/days"/>
    <//>
    <${List} title=${t('more.lists')}>
      <${Row} icon="food" color="var(--k-food)" label=${t('food.library')} sub=${t('more.library.sub')} href="/food/library"/>
      <${Row} icon="list" color="var(--k-food)" label=${t('food.recipes')} href="/food/recipes"/>
      <${Row} icon="list" color="var(--k-str)" label=${t('more.templates')} href="/train/plans"/>
      <${Row} icon="bolt" color="var(--k-str)" label=${t('prog.title')} sub=${t('more.programs.sub')} href="/train/programs"/>
      <${Row} icon="search" color="var(--k-str)" label=${t('more.exercises')} href="/train/library"/>
      <${Row} icon="gym" color="var(--k-str)" label=${t('more.gyms')} sub=${t('more.gyms.sub')} href="/train/gyms"/>
    <//>
    <${List} title=${t('more.settings')}>
      <${Row} icon="gear" color="#8E8E93" label=${t('settings.title')} sub=${t('more.settings.sub')} href="/more/settings"/>
      <${Row} icon="food" color="#8E8E93" label=${t('food.settings')} sub=${t('more.foodSettings.sub')} href="/food/settings"/>
      <${Row} icon="train" color="#8E8E93" label=${t('train.settings')} href="/train/settings"/>
      ${repos.macroProgram.active() ? null : html`<${Row} icon="flame" color="#8E8E93" label=${t('more.journalSettings')} sub=${t('more.journalSettings.sub')} href="/more/journal-settings"/>`}
    <//>
    <${List} title=${t('more.data')}>
      <${Row} icon="save" color="var(--k-cal)" label=${t('backup.title')} sub=${t('more.backup.sub')} href="/more/backup"/>
      <${Row} icon="info" color="#8E8E93" label=${t('about.title')} href="/more/about"/>
    <//>
  <//>`;
}

/* Сколько места занято на телефоне и защищено ли хранилище от очистки */
export function useStorageInfo() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let on = true;
    (async () => {
      try {
        const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
        const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
        if (on) setInfo({ usage: est ? est.usage || 0 : null, quota: est ? est.quota || 0 : null, persisted });
      } catch (e) { if (on) setInfo({ usage: null, quota: null, persisted: null }); }
    })();
    return () => { on = false; };
  }, []);
  return info;
}
/* 0,8 МБ, 10 ГБ */
const size = (b) => (b >= 1073741824 ? t('about.gb', { v: fmtNum(Math.round(b / 1073741824)) }) : t('about.mb', { v: fmtNum(b / 1048576, b < 104857600 ? 1 : 0) }));

export function About() {
  const info = useStorageInfo();
  return html`<${Page} title=${t('about.title')} icon="info" color="linear-gradient(135deg,#5BE7DA,#14B8A6)" back="/more" backLabel=${t('nav.more')}>
    <div class="card pad">
      <p class="about-p">${t('about.text')}</p>
      <div class="kv"><span>${t('about.version')}</span><span>${APP_VERSION}</span></div>
      <div class="kv"><span>${t('about.storage')}</span><span>${info && info.usage != null ? t('about.storage.used', { u: size(info.usage), q: size(info.quota) }) : t('about.storage.v')}</span></div>
      ${info && info.persisted != null ? html`<div class="kv"><span>${t('about.persist')}</span><span>${info.persisted ? t('about.persist.yes') : t('about.persist.no')}</span></div>` : null}
    </div>
    <div class="ltitle">${t('about.sources')}</div>
    <div class="card pad">
      <div class="src"><b>Preact, htm</b><span>MIT, Apache 2.0</span></div>
      <div class="src"><b>Anthropic TypeScript SDK</b><span>MIT</span></div>
      <div class="src"><b>USDA FoodData Central (SR Legacy)</b><span>CC0</span></div>
      <div class="src"><b>Open Food Facts</b><span>ODbL</span></div>
      <div class="src"><b>free-exercise-db</b><span>Unlicense</span></div>
      <div class="hint">${t('about.sources.more')}</div>
    </div>
  <//>`;
}
