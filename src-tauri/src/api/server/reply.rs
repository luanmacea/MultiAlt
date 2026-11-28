//! The two reply formats.
//!
//! - v1 (`/<Name>`): the message as plain text; on an error status the
//!   `ws-error` header repeats it (Lua scripts read errors from there).
//! - v2 (`/v2/<Name>`): `{"Success": status < 300, "Message": ...}`.
//!
//! Routes that hand back a list (`Answer::Json`) send the bare JSON in v1 and
//! put it in `Message` in v2.

use axum::http::header::{HeaderValue, CONTENT_TYPE};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::{json, Value};

const TEXT: &str = "text/plain; charset=utf-8";
const JSON: &str = "application/json; charset=utf-8";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Version {
    V1,
    V2,
}

impl Version {
    pub fn of(path: &str) -> Self {
        if path.starts_with("/v2/") {
            Version::V2
        } else {
            Version::V1
        }
    }

    pub fn render(self, outcome: Outcome) -> Response {
        let answer = match outcome {
            Ok(answer) | Err(answer) => answer,
        };
        match (self, answer) {
            (Version::V1, Answer::Text(status, message)) => {
                let mut response = (status, [(CONTENT_TYPE, TEXT)], message.clone()).into_response();
                if status.as_u16() > 299 {
                    if let Ok(value) = HeaderValue::from_str(&header_safe(&message)) {
                        response.headers_mut().insert("ws-error", value);
                    }
                }
                response
            }
            (Version::V1, Answer::Json(value)) => {
                (StatusCode::OK, [(CONTENT_TYPE, JSON)], value.to_string()).into_response()
            }
            (Version::V2, Answer::Text(status, message)) => {
                let body = json!({ "Success": status.as_u16() < 300, "Message": message });
                (status, [(CONTENT_TYPE, JSON)], body.to_string()).into_response()
            }
            (Version::V2, Answer::Json(value)) => {
                let body = json!({ "Success": true, "Message": value });
                (StatusCode::OK, [(CONTENT_TYPE, JSON)], body.to_string()).into_response()
            }
        }
    }
}

/// A header value cannot carry line breaks or other control characters.
fn header_safe(message: &str) -> String {
    message.chars().map(|c| if c.is_control() { ' ' } else { c }).collect()
}

pub(super) enum Answer {
    Text(StatusCode, String),
    Json(Value),
}

/// `Err` carries the refusal, so routes can stop early with `?`.
pub(super) type Outcome = Result<Answer, Answer>;

impl Answer {
    pub fn text(status: StatusCode, message: impl Into<String>) -> Self {
        Answer::Text(status, message.into())
    }

    pub fn ok(message: impl Into<String>) -> Self {
        Answer::text(StatusCode::OK, message)
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Answer::text(StatusCode::BAD_REQUEST, message)
    }

    pub fn server_error(message: impl Into<String>) -> Self {
        Answer::text(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}
