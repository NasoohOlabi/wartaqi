use std::time::UNIX_EPOCH;

use axum::http::{HeaderMap, HeaderValue, header};
use sanad_core::auth::cookie::{self, DeviceAccount, SwitchError};

pub(crate) use sanad_core::auth::cookie::{
    device_slot_name as slot_name, device_slots as slot_cookies,
};

pub(crate) const SLOT_COUNT: usize = 5;

#[derive(Clone, Debug)]
pub(crate) struct Account {
    pub value: String,
    pub marker: Option<String>,
    pub user_id: String,
    pub name: String,
    pub identifier: String,
    pub expires_http: String,
}

fn verify_value(suffix: &str, value: &str, secret: &str, secure: bool) -> Option<String> {
    let name = cookie::better_auth_name(suffix, secure);
    let header = HeaderValue::from_str(&format!("{name}={value}")).ok()?;
    let mut headers = HeaderMap::new();
    headers.insert(header::COOKIE, header);
    cookie::verify(&headers, &name, secret.as_bytes())
}

fn encoded_cookie_value(value: &str) -> String {
    // Core accepts quoted request cookies and needs bare encoded values for Set-Cookie.
    let value = value.trim();
    value
        .strip_prefix('"')
        .and_then(|value| value.strip_suffix('"'))
        .unwrap_or(value)
        .to_owned()
}

async fn remembered(
    db: &tokio_postgres::Client,
    value: &str,
    marker: Option<&str>,
    secret: &str,
    secure: bool,
) -> Result<Option<Account>, tokio_postgres::Error> {
    let Some(token) = verify_value("session_token", value, secret, secure) else {
        return Ok(None);
    };
    let row = db
        .query_opt(
            r#"
        SELECT u.id::text, u.name, COALESCE(a.verified_phone, ''),
          to_char(s."expiresAt" AT TIME ZONE 'UTC', 'Dy, DD Mon YYYY HH24:MI:SS "GMT"')
        FROM neon_auth.session s JOIN neon_auth."user" u ON u.id = s."userId"
        LEFT JOIN app_accounts a ON a.auth_user_id = u.id::text
        WHERE s.token = $1 AND s."expiresAt" > statement_timestamp()
    "#,
            &[&token],
        )
        .await?;
    Ok(row.map(|r| Account {
        value: encoded_cookie_value(value),
        marker: marker
            .filter(|value| verify_value("dont_remember", value, secret, secure).is_some())
            .map(encoded_cookie_value),
        user_id: r.get(0),
        name: r.get(1),
        identifier: r.get(2),
        expires_http: r.get(3),
    }))
}

pub(crate) async fn active(
    db: &tokio_postgres::Client,
    headers: &HeaderMap,
    secret: &str,
    secure: bool,
) -> Result<Option<Account>, tokio_postgres::Error> {
    remembered(
        db,
        cookie::value(headers, &cookie::better_auth_name("session_token", secure))
            .unwrap_or_default(),
        cookie::value(headers, &cookie::better_auth_name("dont_remember", secure)),
        secret,
        secure,
    )
    .await
}

pub(crate) async fn list(
    db: &tokio_postgres::Client,
    headers: &HeaderMap,
    secret: &str,
    secure: bool,
    active: Option<&Account>,
) -> Result<Vec<Account>, tokio_postgres::Error> {
    let mut accounts = Vec::new();
    if let Some(account) = active {
        accounts.push(account.clone());
    }
    for (name, value) in slot_cookies(headers, secure) {
        let Some((marker, value)) = value.split_once('~') else {
            continue;
        };
        let account = if let Some(account) =
            active.filter(|a| name == slot_name(&a.user_id, secure) && value == a.value)
        {
            Some(account.clone())
        } else {
            remembered(db, value, Some(marker), secret, secure)
                .await?
                .filter(|a| name == slot_name(&a.user_id, secure))
        };
        if let Some(account) = account
            && !accounts.iter().any(|a| a.user_id == account.user_id)
        {
            accounts.push(account);
        }
    }
    Ok(accounts)
}

pub(crate) fn save_cookie(account: &Account, secure: bool) -> String {
    let name = slot_name(&account.user_id, secure);
    let marker = account.marker.as_deref().unwrap_or_default();
    let value = &account.value;
    let lifetime = if account.marker.is_none() {
        format!("; Expires={}", account.expires_http)
    } else {
        String::new()
    };
    let transport = if secure { "; Secure" } else { "" };
    format!("{name}={marker}~{value}; Path=/; HttpOnly; SameSite=Lax{lifetime}{transport}")
}

pub(crate) fn remove_cookie(name: &str, secure: bool) -> String {
    let transport = if secure { "; Secure" } else { "" };
    format!("{name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{transport}")
}

impl Account {
    fn switch_cookie(&self) -> Result<DeviceAccount, SwitchError> {
        // Session-only accounts have no Expires attribute; the core ignores their date.
        let expires_at = if self.marker.is_some() {
            UNIX_EPOCH
        } else {
            httpdate::parse_http_date(&self.expires_http).map_err(|_| SwitchError::InvalidCookie)?
        };
        Ok(DeviceAccount {
            user_id: self.user_id.clone(),
            value: self.value.clone(),
            marker: self.marker.clone(),
            expires_at,
        })
    }
}

pub(crate) fn switch(
    headers: &HeaderMap,
    active: Option<&Account>,
    accounts: &[Account],
    user_id: &str,
    secure: bool,
) -> Result<Vec<String>, SwitchError> {
    let active = active.map(Account::switch_cookie).transpose()?;
    let accounts = accounts
        .iter()
        .map(Account::switch_cookie)
        .collect::<Result<Vec<_>, _>>()?;
    cookie::switch_device_account(headers, secure, active.as_ref(), &accounts, user_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn slot_names_filter_candidates_and_switch_session_cookies() {
        assert_eq!(
            slot_name("abc", false),
            "device-session-ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let account = Account {
            value: "signed".into(),
            marker: Some("marker".into()),
            user_id: "abc".into(),
            name: "name".into(),
            identifier: "".into(),
            expires_http: "Wed, 01 Jan 2031 00:00:00 GMT".into(),
        };
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            HeaderValue::from_str(&format!(
                "{}=marker~signed; device-session-nope=x",
                slot_name("abc", false)
            ))
            .unwrap(),
        );
        assert_eq!(slot_cookies(&headers, false).len(), 1);
        assert!(!save_cookie(&account, false).contains("Expires="));
        let cookies = switch(&headers, None, &[account], "abc", false).unwrap();
        assert_eq!(cookies.len(), 2);
        assert!(cookies[0].starts_with("better-auth.session_token=signed;"));
        assert!(cookies[1].starts_with("better-auth.dont_remember=marker;"));
    }

    #[test]
    fn switch_parks_the_current_account_and_restores_persistent_cookie_attributes() {
        let expires_http = "Wed, 01 Jan 2031 00:00:00 GMT".to_owned();
        let active = Account {
            value: "active-signed".into(),
            marker: Some("marker".into()),
            user_id: "active".into(),
            name: "Current".into(),
            identifier: String::new(),
            expires_http: expires_http.clone(),
        };
        let selected = Account {
            value: "other-signed".into(),
            marker: None,
            user_id: "other".into(),
            name: "Other".into(),
            identifier: String::new(),
            expires_http: expires_http.clone(),
        };
        let accounts = [active.clone(), selected];
        let mut headers = HeaderMap::new();
        let cookies = switch(&headers, Some(&active), &accounts, "other", true).unwrap();
        assert_eq!(cookies[0], save_cookie(&active, true));
        assert_eq!(
            cookies[1],
            format!(
                "__Secure-better-auth.session_token=other-signed; Path=/; HttpOnly; SameSite=Lax; Expires={expires_http}; Secure"
            )
        );
        assert_eq!(
            cookies[2],
            "__Secure-better-auth.dont_remember=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"
        );
        let other_slot = save_cookie(&accounts[1], true);
        assert!(other_slot.contains(&format!("; Expires={expires_http}; Secure")));
        let active_slot = cookies[0].split_once(';').unwrap().0;
        headers.insert(header::COOKIE, HeaderValue::from_str(active_slot).unwrap());
        assert_eq!(
            switch(&headers, Some(&active), &accounts, "other", true)
                .unwrap()
                .as_slice(),
            &cookies[1..]
        );
        assert_eq!(
            switch(&headers, Some(&active), &accounts, "missing", true),
            Err(SwitchError::NotFound)
        );
        let over_limit = accounts
            .into_iter()
            .chain((0..4).map(|id| Account {
                user_id: id.to_string(),
                ..active.clone()
            }))
            .collect::<Vec<_>>();
        assert_eq!(
            switch(&HeaderMap::new(), Some(&active), &over_limit, "other", true),
            Err(SwitchError::LimitReached)
        );
    }

    #[test]
    fn session_only_marker_requires_the_better_auth_signature() {
        let secret = "synthetic-secret-for-session-fixture";
        let marker =
            crate::auth_get_session::signed_cookie("dont_remember", "true", secret, true, false);
        let value = marker.split_once(';').unwrap().0.split_once('=').unwrap().1;
        assert_eq!(
            verify_value("dont_remember", value, secret, true).as_deref(),
            Some("true")
        );
        let quoted = format!("\"{value}\"");
        assert!(verify_value("dont_remember", &quoted, secret, true).is_some());
        assert_eq!(encoded_cookie_value(&quoted), value);
        assert_eq!(verify_value("dont_remember", "true", secret, true), None);
        assert_eq!(verify_value("dont_remember", value, "wrong", true), None);
    }
}
