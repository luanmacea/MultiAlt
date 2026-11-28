// Economy: asset details and buying a product with Robux.

/// Who sells an asset.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AssetCreator {
    #[serde(rename = "Id", default)]
    pub id: i64,
}

/// `economy/v2/assets/{id}/details` (the API speaks PascalCase here).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct AssetDetails {
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_for_sale: bool,
    pub price_in_robux: Option<i64>,
    pub product_id: Option<i64>,
    #[serde(default)]
    pub creator: AssetCreator,
}

/// The answer of a purchase.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseResult {
    pub purchased: bool,
    pub error_msg: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

pub async fn get_asset_details(asset_id: i64, security_token: Option<&str>) -> Result<AssetDetails, String> {
    let request = http_client::client()
        .get(format!("{}/v2/assets/{}/details", endpoints::host("economy"), asset_id))
        .maybe_account(security_token)
        .accept_json();
    let response = send_once(request).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get asset details", &response));
    }
    decode_json(response, "Failed to parse asset details").await
}

/// Buys `product_id`, stating the price and seller the screen showed: Roblox
/// refuses the purchase if either changed in the meantime.
pub async fn purchase_product(
    security_token: &str,
    product_id: i64,
    shown_price: i64,
    shown_seller_id: i64,
) -> Result<PurchaseResult, String> {
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;
    let request = http_client::client()
        .post(format!("{}/v1/purchases/products/{}", endpoints::host("economy"), product_id))
        .with_account(security_token)
        .json(&serde_json::json!({
            "expectedCurrency": 1,
            "expectedPrice": shown_price,
            "expectedSellerId": shown_seller_id,
        }));
    let response = crate::api::auth::send_with_csrf_retry(request, &csrf).await?;
    if !response.status().is_success() {
        return Err(format!("Purchase failed: {}", body_text(response).await));
    }
    decode_json(response, "Failed to parse purchase result").await
}
