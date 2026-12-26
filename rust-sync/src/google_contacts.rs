use crate::{ledger::valid_uuid, whatsapp_contact::canonical_phone, writes::Error};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

#[derive(Deserialize)]
struct DesktopCredentials {
    installed: Client,
}

#[derive(Deserialize)]
struct Client {
    client_id: String,
    client_secret: String,
}

fn config() -> Option<(Client, String, String)> {
    let DesktopCredentials { installed: client } =
        serde_json::from_str(&std::env::var("GOOGLE_CONTACTS_CLIENT_JSON").ok()?).ok()?;
    let token = std::env::var("GOOGLE_CONTACTS_REFRESH_TOKEN").ok()?;
    let email = std::env::var("GOOGLE_CONTACTS_EMAIL").ok()?;
    if !client.client_id.ends_with(".apps.googleusercontent.com")
        || client.client_secret.trim().is_empty()
        || token.trim().is_empty()
        || email.trim().is_empty()
    {
        return None;
    }
    Some((client, token, email))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Contact {
    student_id: String,
    phone: String,
    account: String,
}

pub(crate) async fn prepare(
    tx: &Transaction<'_>,
    input: Value,
) -> Result<(Contact, String), Error> {
    let contact: Contact = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    if !valid_uuid(&contact.student_id) || !canonical_phone(&contact.phone) {
        return Err(Error::Invalid);
    }
    let row = tx
        .query_opt(
            "SELECT name FROM students WHERE id = $1::text::uuid
             AND $2 IN (whatsapp, personal_phone, father_phone, mother_phone, other_phone)",
            &[&contact.student_id, &contact.phone],
        )
        .await?
        .ok_or(Error::Conflict)?;
    Ok((contact, row.get(0)))
}

pub(crate) fn account() -> Option<String> {
    config().map(|(_, _, email)| email)
}

async fn response(request: reqwest::RequestBuilder) -> Option<Value> {
    request
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()
}

pub(crate) async fn create(contact: Contact, name: String) -> Option<Value> {
    let (client, refresh, email) = config()?;
    if email != contact.account {
        return None;
    }
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;
    let authorization = response(http.post("https://oauth2.googleapis.com/token").form(&[
        ("grant_type", "refresh_token"),
        ("client_id", &client.client_id),
        ("client_secret", &client.client_secret),
        ("refresh_token", &refresh),
    ]))
    .await?;
    let bearer = authorization["access_token"].as_str()?;
    let identity = response(
        http.get("https://openidconnect.googleapis.com/v1/userinfo")
            .bearer_auth(bearer),
    )
    .await?;
    if identity["email_verified"] != true
        || !identity["email"].as_str()?.eq_ignore_ascii_case(&email)
    {
        return None;
    }
    let saved = response(
        http.post("https://people.googleapis.com/v1/people:createContact")
            .bearer_auth(bearer)
            .json(&json!({"names": [{"givenName": name}], "phoneNumbers": [{"value": contact.phone}]})),
    )
    .await?;
    saved["resourceName"].as_str()?;
    Some(json!({"saved": true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn prepare_uses_the_saved_name_and_requires_the_saved_number() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        let connection = tokio::spawn(connection);
        let tx = client.transaction().await.unwrap();
        let student: String = tx
            .query_one("INSERT INTO students (id, name, active, mother_phone) VALUES (gen_random_uuid(), 'Synthetic Google contact', false, '+12025550123') RETURNING id::text", &[])
            .await
            .unwrap()
            .get(0);
        let input =
            |phone| json!({"studentId": student, "phone": phone, "account": "office@example.org"});
        let (contact, name) = prepare(&tx, input("+12025550123")).await.unwrap();
        assert_eq!(name, "Synthetic Google contact");
        assert_eq!(contact.phone, "+12025550123");
        assert_eq!(contact.account, "office@example.org");
        assert!(matches!(
            prepare(&tx, input("+12025550124")).await,
            Err(Error::Conflict)
        ));
        assert!(matches!(
            prepare(&tx, input("+02025550123")).await,
            Err(Error::Invalid)
        ));
        let mut override_name = input("+12025550123");
        override_name["name"] = json!("Spoofed name");
        assert!(matches!(
            prepare(&tx, override_name).await,
            Err(Error::Invalid)
        ));
        tx.rollback().await.unwrap();
        drop(client);
        connection.await.unwrap().unwrap();
    }
}
