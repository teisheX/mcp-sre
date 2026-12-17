<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  Activity,
  ArrowRight,
  Eye,
  EyeOff,
  Sun,
  Moon,
  LockKeyhole,
  LoaderCircle,
  Check,
} from 'lucide-vue-next';
import { session } from '../stores/session';
import { ui } from '../stores/ui';
import { ApiError, errorMessage } from '../api';
import ObservationEye from '../components/login/ObservationEye.vue';
const identifier = ref(''),
  password = ref(''),
  busy = ref(false),
  error = ref('');
const showPassword = ref(false),
  privateFocus = ref(false),
  success = ref(false);
const router = useRouter();
async function submit() {
  if (busy.value || success.value) return;
  busy.value = true;
  error.value = '';
  try {
    await session.login(identifier.value, password.value);
    password.value = '';
    success.value = true;
    await router.replace('/');
  } catch (e) {
    // Keep permission errors visible. Do not expose account-specific server details on 401.
    error.value =
      e instanceof ApiError && e.status === 401
        ? 'Não foi possível entrar. Confira seu login e sua senha.'
        : errorMessage(e);
    password.value = '';
    success.value = false;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <main class="access-page">
    <section class="access-visual" aria-labelledby="access-heading">
      <div class="access-grid" aria-hidden="true"></div>
      <a class="access-brand" href="/login" aria-label="MCP SRE — acesso ao console">
        <span class="access-brand-mark"><Activity :size="23" :stroke-width="1.6" /></span>
        <span>MCP <span class="access-brand-slash">/</span> SRE</span>
        <span class="access-brand-label">CONSOLE OPERACIONAL</span>
      </a>
      <div class="access-intro">
        <p class="access-eyebrow"><span></span> OBSERVABILIDADE EM PERSPECTIVA</p>
        <h1 id="access-heading">Clareza em cada sinal.<br /><em>Contexto para decidir.</em></h1>
        <p>Métricas, serviços e incidentes.<br />Um olhar integrado sobre sua operação.</p>
      </div>
      <div class="access-optic">
        <ObservationEye :privacy="privateFocus" />
        <span class="optic-coordinate optic-coordinate-top" aria-hidden="true">MCP / OPTICAL INTERFACE</span>
        <span class="optic-coordinate optic-coordinate-bottom" aria-hidden="true"
          >01 — OBSERVAR &nbsp; / &nbsp; 02 — COMPREENDER</span
        >
      </div>
      <div class="access-bottom">
        <span class="access-bottom-line"></span>
        <div>
          <strong>Observe. Entenda. Decida.</strong><span>Visibilidade para uma operação consciente.</span>
        </div>
        <span class="access-index" aria-hidden="true">MCP—04</span>
      </div>
    </section>
    <section class="access-form-side" aria-labelledby="signin-heading">
      <button
        class="access-theme"
        :aria-label="ui.theme.value === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'"
        @click="ui.toggle()"
      >
        <Sun v-if="ui.theme.value === 'dark'" :size="18" /><Moon v-else :size="18" />
      </button>
      <div class="access-card">
        <div class="access-card-top">
          <span class="access-lock"><LockKeyhole :size="21" :stroke-width="1.6" /></span
          ><span>ACESSO AO WORKSPACE</span><span class="access-card-index" aria-hidden="true">/ 01</span>
        </div>
        <form class="access-form" :aria-busy="busy" @submit.prevent="submit">
          <h2 id="signin-heading">Bem-vindo de volta<span>.</span></h2>
          <p class="access-form-description">Entre com sua conta para continuar.</p>
          <div v-if="session.notice.value" class="access-message access-notice" role="status">
            {{ session.notice.value }}
          </div>
          <div v-if="error" id="login-error" class="access-message access-error" role="alert">
            {{ error }}
          </div>
          <label for="identifier">E-mail ou usuário</label>
          <input
            id="identifier"
            v-model="identifier"
            name="username"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
            :disabled="busy || success"
            placeholder="Seu identificador"
            maxlength="254"
            :aria-describedby="error ? 'login-error' : undefined"
          />
          <div class="access-password-label">
            <label for="password">Senha</label
            ><span v-if="privateFocus" class="access-privacy" role="status">Olhar em pausa</span>
          </div>
          <div class="access-password">
            <input
              id="password"
              v-model="password"
              name="password"
              :type="showPassword ? 'text' : 'password'"
              autocomplete="current-password"
              required
              :disabled="busy || success"
              :aria-describedby="error ? 'login-error' : undefined"
              @focus="privateFocus = true"
              @blur="privateFocus = false"
            />
            <button
              type="button"
              class="access-reveal"
              :aria-label="showPassword ? 'Ocultar senha' : 'Mostrar senha'"
              :aria-pressed="showPassword"
              aria-controls="password"
              :disabled="busy || success"
              @click="showPassword = !showPassword"
            >
              <EyeOff v-if="showPassword" :size="18" /><Eye v-else :size="18" />
            </button>
          </div>
          <button class="access-submit" type="submit" :disabled="busy || success">
            <span>{{
              success ? 'Acesso validado' : busy ? 'Validando acesso…' : 'Entrar no workspace'
            }}</span>
            <Check v-if="success" :size="19" /><LoaderCircle
              v-else-if="busy"
              class="access-spinner"
              :size="19"
            /><ArrowRight v-else :size="19" />
          </button>
          <p class="access-footnote"><LockKeyhole :size="13" /> Utilize sua conta de acesso ao MCP / SRE.</p>
        </form>
        <div class="access-card-footer"><span>MCP / SRE</span><span>Observabilidade operacional</span></div>
      </div>
      <p class="access-caption">Informação que orienta. Contexto que importa.</p>
    </section>
  </main>
</template>
<style scoped>
.access-page {
  --access-text: #ecf3fd;
  --access-muted: #a0aec2;
  min-height: 100svh;
  display: grid;
  grid-template-columns: minmax(0, 1.18fr) minmax(440px, 1fr);
  background: #050b16;
  color: var(--access-text);
  color-scheme: dark;
  isolation: isolate;
}
.access-visual {
  min-width: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 44px 8% 34px;
  overflow: hidden;
  background:
    radial-gradient(ellipse at 48% 57%, #11304770, transparent 52%),
    radial-gradient(ellipse at 15% 10%, #111d3f70, transparent 60%), #060e1b;
  border-right: 1px solid #23344866;
}
.access-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(#6ca5d408 1px, transparent 1px), linear-gradient(90deg, #6ca5d408 1px, transparent 1px);
  background-size: 64px 64px;
  mask-image: radial-gradient(ellipse at center, #000, transparent 75%);
  pointer-events: none;
}
.access-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  color: #eef4ff;
  text-decoration: none;
  font-size: 19px;
  letter-spacing: 0.03em;
  font-weight: 650;
  position: relative;
  width: fit-content;
}
.access-brand-mark {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: 1px solid #5ec4df50;
  border-radius: 12px;
  color: #8fe3f2;
  background: #14304470;
}
.access-brand-slash {
  color: #4e7896;
  margin: 0 3px;
  font-weight: 400;
}
.access-brand-label {
  font-size: 8px;
  color: #8d9eb5;
  font-weight: 500;
  letter-spacing: 0.18em;
  max-width: 80px;
  line-height: 1.7;
  padding-left: 17px;
  margin-left: 9px;
  border-left: 1px solid #324058;
}
.access-intro {
  position: relative;
  z-index: 1;
  margin-top: clamp(45px, 7vh, 90px);
  pointer-events: none;
}
.access-eyebrow {
  font-size: 9px;
  letter-spacing: 0.2em;
  color: #8cbed3;
  font-weight: 600;
  margin: 0 0 22px;
  display: flex;
  align-items: center;
  gap: 10px;
}
.access-eyebrow > span {
  width: 5px;
  height: 5px;
  background: #86c9db;
  border-radius: 50%;
  box-shadow: 0 0 12px #61d3e340;
}
.access-intro h1 {
  font-size: clamp(29px, 3vw, 47px);
  font-weight: 450;
  line-height: 1.2;
  letter-spacing: -0.045em;
  margin: 0 0 20px;
}
.access-intro h1 em {
  font-style: normal;
  color: #88adca;
}
.access-intro > p:last-child {
  color: #9babc0;
  font-size: 13px;
  line-height: 1.8;
  margin: 0;
}
.access-optic {
  position: relative;
  flex: 1;
  min-height: 310px;
  margin: -10px -15% 0;
}
.optic-coordinate {
  position: absolute;
  color: #64859c;
  font:
    8px ui-monospace,
    monospace;
  letter-spacing: 0.15em;
  left: 12%;
}
.optic-coordinate-top {
  top: 12%;
}
.optic-coordinate-bottom {
  bottom: 7%;
}
.access-bottom {
  position: relative;
  display: flex;
  align-items: center;
  gap: 15px;
  margin-top: 12px;
}
.access-bottom-line {
  width: 26px;
  height: 1px;
  background: #6bafc7;
}
.access-bottom strong {
  display: block;
  color: #b8c9db;
  font-size: 11px;
  font-weight: 500;
}
.access-bottom div > span {
  display: block;
  color: #8192a9;
  font-size: 10px;
  margin-top: 3px;
}
.access-index {
  margin-left: auto;
  color: #5e7d94;
  font:
    9px ui-monospace,
    monospace;
  letter-spacing: 0.12em;
}
.access-form-side {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  padding: 90px 45px;
  background: radial-gradient(ellipse at 100% 5%, #26234722, transparent 60%), #080f1c;
}
.access-theme {
  position: absolute;
  right: 32px;
  top: 32px;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: #b0c1d8;
  border: 1px solid #263448;
  background: #101a29;
}
.access-card {
  width: 100%;
  max-width: 430px;
  background: linear-gradient(145deg, #152134ae, #0c1423e8);
  border: 1px solid #31415999;
  border-radius: 22px;
  box-shadow:
    0 30px 80px #0003,
    inset 0 1px 0 #ffffff06;
  backdrop-filter: blur(14px);
  animation: access-arrive 0.8s ease both;
}
.access-card-top {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 27px 30px 0;
  font-size: 8px;
  letter-spacing: 0.16em;
  color: #a8bdd2;
}
.access-lock {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  background: #18334360;
  border: 1px solid #3a677a70;
  border-radius: 12px;
  color: #8dc9dc;
}
.access-card-index {
  margin-left: auto;
  color: #7e94ad;
  font-family: ui-monospace, monospace;
}
.access-form {
  padding: 31px 30px 27px;
}
.access-form h2 {
  color: #edf4fc;
  font-size: 27px;
  font-weight: 500;
  letter-spacing: -0.045em;
  margin: 0 0 9px;
}
.access-form h2 > span {
  color: #75c5db;
}
.access-form-description {
  color: var(--access-muted);
  font-size: 12px;
  margin: 0 0 31px;
}
.access-form label {
  display: block;
  color: #ccdae9;
  font-size: 11px;
  font-weight: 500;
  margin-bottom: 9px;
}
.access-form input {
  appearance: none;
  width: 100%;
  height: 48px;
  border: 1px solid #3a4a60;
  background: #070e1db0;
  border-radius: 9px;
  padding: 0 14px;
  color: #ecf4ff;
  font-size: 14px;
  transition:
    border-color 0.2s,
    box-shadow 0.2s;
}
.access-form input::placeholder {
  color: #8797af;
}
.access-form input:focus {
  border-color: #84cee4;
  outline: 2px solid #66c7e12e;
  outline-offset: 2px;
  box-shadow: 0 0 0 4px #62c4d90a;
}
.access-form input:autofill {
  box-shadow: 0 0 0 60px #142235 inset;
  -webkit-text-fill-color: #ecf4ff;
}
.access-password-label {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-top: 23px;
}
.access-privacy {
  font-size: 10px;
  color: #9bbfcd;
}
.access-password {
  position: relative;
}
.access-password input {
  padding-right: 52px;
}
.access-reveal {
  position: absolute;
  right: 3px;
  top: 3px;
  width: 43px;
  height: 42px;
  display: grid;
  place-items: center;
  color: #afc3d7;
  background: transparent;
  border: 0;
  border-radius: 7px;
}
.access-reveal:hover {
  color: #d0f6ff;
  background: #22314a;
}
.access-submit {
  display: flex;
  width: 100%;
  justify-content: space-between;
  align-items: center;
  height: 49px;
  margin-top: 29px;
  padding: 0 17px;
  background: linear-gradient(110deg, #b1e5f0, #7bbbd5);
  border: 1px solid #b5e8f0;
  border-radius: 9px;
  color: #072034;
  font-size: 12px;
  font-weight: 650;
  box-shadow: 0 4px 20px #66cae013;
  transition: filter 0.2s;
}
.access-submit:hover:not(:disabled) {
  filter: brightness(1.08);
}
.access-submit:disabled {
  opacity: 0.7;
  cursor: wait;
}
.access-footnote {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: #94a7be;
  font-size: 10px;
  margin: 19px 0 0;
}
.access-card-footer {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  border-top: 1px solid #2b3c5066;
  padding: 16px 30px;
  color: #8f9fb7;
  font-size: 9px;
}
.access-card-footer > span:first-child {
  letter-spacing: 0.08em;
  color: #aebfd1;
}
.access-caption {
  margin: 25px 0 0;
  color: #8a9ab1;
  font-size: 10px;
  text-align: center;
}
.access-message {
  border: 1px solid #594253;
  background: #36202c60;
  padding: 11px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.6;
  margin-bottom: 22px;
}
.access-error {
  color: #ffc0cb;
}
.access-notice {
  color: #e7c994;
  background: #332b1c;
  border-color: #655431;
}
.access-page button:focus-visible,
.access-brand:focus-visible {
  outline: 2px solid #a2e4f2;
  outline-offset: 4px;
}
.access-spinner {
  animation: access-spin 1.2s linear infinite;
}
@keyframes access-spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes access-arrive {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
@media (min-width: 1600px) {
  .access-visual {
    padding-left: 12%;
    padding-right: 10%;
  }
  .access-optic {
    min-height: 420px;
  }
}
@media (max-width: 1100px) {
  .access-page {
    grid-template-columns: minmax(0, 1fr) minmax(390px, 1fr);
  }
  .access-visual {
    padding: 32px 8%;
  }
  .access-form-side {
    padding: 85px 25px;
  }
  .access-brand-label {
    display: none;
  }
  .access-intro h1 {
    font-size: 32px;
  }
  .access-optic {
    margin-inline: -23%;
    min-height: 330px;
  }
  .access-index {
    display: none;
  }
}
@media (max-width: 760px) {
  .access-page {
    grid-template-columns: 1fr;
  }
  .access-visual {
    padding: 24px 25px 0;
    border-right: 0;
  }
  .access-brand {
    font-size: 17px;
  }
  .access-brand-mark {
    width: 34px;
    height: 34px;
  }
  .access-intro {
    margin-top: 28px;
  }
  .access-eyebrow {
    font-size: 8px;
    margin-bottom: 14px;
  }
  .access-intro h1 {
    font-size: 29px;
    margin-bottom: 12px;
  }
  .access-intro > p:last-child {
    display: none;
  }
  .access-optic {
    height: 180px;
    min-height: 180px;
    margin: -12px 0 -8px;
  }
  .optic-coordinate {
    display: none;
  }
  .access-bottom {
    display: none;
  }
  .access-form-side {
    padding: 8px 20px 28px;
    background: #080f1c;
  }
  .access-theme {
    position: fixed;
    z-index: 5;
    top: 23px;
    right: 22px;
    width: 35px;
    height: 35px;
  }
  .access-card {
    max-width: 460px;
    border-radius: 18px;
  }
  .access-card-top {
    padding: 23px 24px 0;
  }
  .access-form {
    padding: 25px 24px 24px;
  }
  .access-card-footer {
    padding-inline: 24px;
  }
  .access-form input {
    font-size: 16px;
  }
  .access-form h2 {
    font-size: 26px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .access-card,
  .access-spinner {
    animation: none;
  }
  .access-page * {
    transition: none;
  }
}
</style>
