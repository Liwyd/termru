//! Public release metadata and bounded downloads from the Termru repository.

use std::time::Duration;

use reqwest::{Client, Response, StatusCode, redirect};
use semver::Version;
use serde::Deserialize;
use tauri::Url;

use crate::app_error::CommandError;

const RELEASE_API: &str = "https://api.github.com/repos/Liwyd/termru/releases/latest";
const REPOSITORY: &str = "https://github.com/Liwyd/termru/releases";
const MAX_METADATA: u64 = 2 * 1024 * 1024;
pub(super) const MAX_ARTIFACT: u64 = 256 * 1024 * 1024;

#[derive(Debug, Deserialize)]
pub(super) struct Release {
    pub tag_name: String,
    pub draft: bool,
    pub prerelease: bool,
    pub assets: Vec<Asset>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(super) struct Asset {
    id: u64,
    pub name: String,
    pub size: u64,
    browser_download_url: Url,
}

impl Release {
    pub fn newer_version(&self, installed: &Version) -> Result<Option<Version>, CommandError> {
        if self.draft || self.prerelease {
            return Ok(None);
        }
        let version = self
            .tag_name
            .strip_prefix('v')
            .ok_or_else(|| CommandError::new("The GitHub release has an invalid version tag"))?;
        let version = Version::parse(version)
            .map_err(|_| CommandError::new("The GitHub release has an invalid version tag"))?;
        // Build metadata has no bearing on SemVer precedence.
        Ok(
            (version.pre.is_empty() && version.cmp_precedence(installed).is_gt())
                .then_some(version),
        )
    }

    pub fn page(&self) -> String {
        format!("{REPOSITORY}/tag/{}", self.tag_name)
    }

    pub fn asset(&self, name: &str) -> Result<Asset, CommandError> {
        if let Some(asset) = self.assets.iter().find(|asset| asset.name == name) {
            self.validate_asset(asset)?;
            return Ok(asset.clone());
        }
        Err(CommandError::with_code(
            "missing_asset",
            format!("This release is missing {name}. Check again later or open GitHub."),
        ))
    }

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    pub fn desktop_asset(&self, url: &Url, extension: &str) -> Result<Asset, CommandError> {
        let asset = self
            .assets
            .iter()
            .find(|asset| &asset.browser_download_url == url && asset.name.ends_with(extension))
            .ok_or_else(|| {
                CommandError::new(
                    "The signed update manifest points to an unexpected release asset",
                )
            })?;
        self.validate_asset(asset)?;
        Ok(asset.clone())
    }

    fn validate_asset(&self, asset: &Asset) -> Result<(), CommandError> {
        if canonical_asset_url(&self.tag_name, &asset.name).as_ref()
            != Some(&asset.browser_download_url)
        {
            return Err(CommandError::new(
                "The release asset URL does not belong to this Termru release",
            ));
        }
        if asset.size == 0 || asset.size > MAX_ARTIFACT {
            return Err(CommandError::new("The release asset size is invalid"));
        }
        Ok(())
    }
}

fn canonical_asset_url(tag: &str, name: &str) -> Option<Url> {
    // Published package names and semver tags use this character set. In
    // particular, URL syntax and path delimiters cannot come from metadata.
    let is_safe = |value: &str| {
        !value.is_empty()
            && value != "."
            && value != ".."
            && value.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'+')
            })
    };
    if !is_safe(tag) || !is_safe(name) {
        return None;
    }
    Url::parse(&format!("{REPOSITORY}/download/{tag}/{name}")).ok()
}

fn allowed_asset_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && matches!(
            url.host_str(),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
        )
}

fn client(is_asset: bool, timeout: Duration) -> Result<Client, CommandError> {
    let redirect = if is_asset {
        redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 5 && allowed_asset_redirect(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("unexpected GitHub release asset redirect")
            }
        })
    } else {
        redirect::Policy::none()
    };
    Client::builder()
        .user_agent(concat!("Termru/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(25))
        .timeout(timeout)
        .redirect(redirect)
        .build()
        .map_err(|_| CommandError::new("Termru could not initialize its update connection"))
}

pub(super) async fn latest() -> Result<Release, CommandError> {
    let response = client(false, Duration::from_secs(30))?
        .get(RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| {
            CommandError::new("Could not check GitHub for updates. Check your connection.")
        })?;
    if response.status() == StatusCode::TOO_MANY_REQUESTS
        || (response.status() == StatusCode::FORBIDDEN
            && response
                .headers()
                .get("x-ratelimit-remaining")
                .is_some_and(|value| value == "0"))
    {
        return Err(CommandError::new(
            "GitHub has temporarily limited update checks. Try again later.",
        ));
    }
    if !response.status().is_success() {
        return Err(CommandError::new(format!(
            "GitHub returned HTTP {} while checking for updates",
            response.status().as_u16()
        )));
    }
    serde_json::from_slice(&read_metadata(response).await?)
        .map_err(|_| CommandError::new("GitHub returned invalid release metadata"))
}

pub(super) async fn asset_response(asset: &Asset) -> Result<Response, CommandError> {
    let timeout = if asset.name == "latest.json" {
        30
    } else {
        15 * 60
    };
    let response = client(true, Duration::from_secs(timeout))?
        .get(asset.browser_download_url.clone())
        .send()
        .await
        .map_err(|_| {
            CommandError::new("Could not download the release asset from GitHub. Try again.")
        })?;
    if response.status() != StatusCode::OK {
        return Err(CommandError::new(format!(
            "GitHub returned HTTP {} for the release asset",
            response.status().as_u16()
        )));
    }
    if response
        .content_length()
        .is_some_and(|length| length != asset.size)
    {
        return Err(CommandError::new(
            "The release asset size differs from GitHub metadata",
        ));
    }
    Ok(response)
}

pub(super) async fn read_metadata(mut response: Response) -> Result<Vec<u8>, CommandError> {
    if response
        .content_length()
        .is_some_and(|size| size > MAX_METADATA)
    {
        return Err(CommandError::new("The update metadata exceeds 2 MiB"));
    }
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| CommandError::new("Could not read update metadata from GitHub"))?
    {
        if (data.len() + chunk.len()) as u64 > MAX_METADATA {
            return Err(CommandError::new("The update metadata exceeds 2 MiB"));
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag_name: &str, draft: bool, prerelease: bool) -> Release {
        Release {
            tag_name: tag_name.into(),
            draft,
            prerelease,
            assets: vec![],
        }
    }

    #[test]
    fn only_strictly_newer_stable_versions_are_offered() {
        let installed = Version::new(1, 2, 3);
        for tag in ["v1.2.3", "v1.2.3+rebuild", "v1.2.2", "v2.0.0-rc.1"] {
            assert_eq!(
                release(tag, false, false).newer_version(&installed).ok(),
                Some(None)
            );
        }
        assert_eq!(
            release("v2.0.0", true, false)
                .newer_version(&installed)
                .ok(),
            Some(None)
        );
        assert_eq!(
            release("v2.0.0", false, true)
                .newer_version(&installed)
                .ok(),
            Some(None)
        );
        assert_eq!(
            release("v1.10.0", false, false)
                .newer_version(&installed)
                .ok(),
            Some(Some(Version::new(1, 10, 0)))
        );
        assert!(
            release("next", false, false)
                .newer_version(&installed)
                .is_err()
        );
    }

    #[test]
    fn assets_cannot_redirect_to_arbitrary_repositories_or_origins() {
        for name in [
            "../setup.exe",
            "update.apk?token=x",
            "/update.apk",
            "%2E%2E",
            "",
        ] {
            assert!(canonical_asset_url("v1.2.3", name).is_none());
        }
        let valid = canonical_asset_url("v1.2.3", "Termru_1.2.3_arm64-v8a.apk");
        assert_eq!(
            valid.as_ref().map(Url::as_str),
            Some(
                "https://github.com/Liwyd/termru/releases/download/v1.2.3/Termru_1.2.3_arm64-v8a.apk"
            )
        );
        for raw in [
            "https://release-assets.githubusercontent.com.evil.invalid/asset",
            "http://release-assets.githubusercontent.com/asset",
            "https://release-assets.githubusercontent.com:8443/asset",
            "https://user@release-assets.githubusercontent.com/asset",
            "https://github.com/other/project/releases/download/v1.2.3/file",
            "https://127.0.0.1/asset",
        ] {
            assert!(!allowed_asset_redirect(&Url::parse(raw).expect("test URL")));
        }
        assert!(allowed_asset_redirect(
            &Url::parse("https://release-assets.githubusercontent.com/asset?token=abc")
                .expect("test URL")
        ));
    }

    #[test]
    fn missing_or_substituted_assets_fail_before_downloading() {
        let mut release = release("v1.2.3", false, false);
        assert_eq!(
            release
                .asset("latest.json")
                .err()
                .and_then(|error| error.code),
            Some("missing_asset".into())
        );
        release.assets.push(Asset {
            id: 1,
            name: "latest.json".into(),
            size: 10,
            browser_download_url: Url::parse(
                "https://github.com/other/repo/releases/download/v1.2.3/latest.json",
            )
            .expect("test URL"),
        });
        assert!(release.asset("latest.json").is_err());
    }
}
