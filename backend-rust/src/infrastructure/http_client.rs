use crate::error::{AppError, Result};
use serde_json::Value;
pub async fn bounded_json(response: reqwest::Response, limit: usize) -> Result<Value> {
    if !response.status().is_success() {
        return Err(AppError::upstream());
    }
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(AppError::upstream());
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| AppError::upstream())? {
        if bytes.len() + chunk.len() > limit {
            return Err(AppError::upstream());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| AppError::upstream())
}
