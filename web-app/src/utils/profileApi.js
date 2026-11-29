/**
 * Cloudflare Pages Functions (/api/profile) client for per-user GAS_WEB_APP_URL registry.
 *
 * Gracefully returns null if the backend endpoint or D1 binding is unavailable
 * (e.g. during local `vite dev` without wrangler), allowing seamless fallback to local storage.
 */

const PROFILE_ENDPOINT = '/api/profile';

function pickBearerToken({ profileToken, idToken } = {}) {
  const cleanProfile = String(profileToken || '').trim();
  if (cleanProfile) return cleanProfile;
  return String(idToken || '').trim();
}

export async function fetchUserProfile({ idToken, profileToken } = {}) {
  const bearer = pickBearerToken({ profileToken, idToken });
  if (!bearer) return null;

  try {
    const response = await fetch(PROFILE_ENDPOINT, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${bearer}`,
      },
    });
    if (!response.ok) {
      return null;
    }
    const json = await response.json();
    if (!json || json.ok !== true) {
      return null;
    }
    return {
      email: String(json.email || '').trim().toLowerCase(),
      profile: json.profile || null,
      profileToken: String(json.profileToken || '').trim(),
      profileExp: Number(json.profileExp) || 0,
    };
  } catch {
    return null;
  }
}

export async function saveUserProfile({
  gasUrl,
  defaultLang = 'English',
  uiLang = 'vi',
  idToken,
  profileToken,
} = {}) {
  const bearer = pickBearerToken({ profileToken, idToken });
  const cleanGasUrl = String(gasUrl || '').trim();
  if (!bearer || !cleanGasUrl) return null;

  try {
    const response = await fetch(PROFILE_ENDPOINT, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        gasUrl: cleanGasUrl,
        defaultLang,
        uiLang,
      }),
    });
    if (!response.ok) {
      return null;
    }
    const json = await response.json();
    if (!json || json.ok !== true) {
      return null;
    }
    return {
      email: String(json.email || '').trim().toLowerCase(),
      profile: json.profile || null,
      profileToken: String(json.profileToken || '').trim(),
      profileExp: Number(json.profileExp) || 0,
    };
  } catch {
    return null;
  }
}
