use std::path::PathBuf;

const APP_ID: &str = "com.balsa.workbench";
const MAX_JUMP_LIST_ITEMS: usize = 12;

#[cfg(windows)]
pub fn set_app_user_model_id() {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    unsafe {
        let _ = SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(APP_ID));
    }
}

#[cfg(not(windows))]
pub fn set_app_user_model_id() {}

fn collect_projects(projects: Vec<String>) -> Vec<PathBuf> {
    let mut cleaned: Vec<PathBuf> = Vec::new();
    for raw in projects {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        if !path.is_dir() {
            continue;
        }
        let abs = std::fs::canonicalize(&path)
            .map(crate::util::strip_verbatim_prefix)
            .unwrap_or(path);
        if cleaned.iter().any(|p| p == &abs) {
            continue;
        }
        cleaned.push(abs);
        if cleaned.len() >= MAX_JUMP_LIST_ITEMS {
            break;
        }
    }
    cleaned
}

#[tauri::command]
pub fn sync_jump_list(projects: Vec<String>) -> Result<(), String> {
    let dirs = collect_projects(projects);
    sync_impl(dirs)
}

#[cfg(windows)]
fn sync_impl(dirs: Vec<PathBuf>) -> Result<(), String> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
    use windows::Win32::UI::Shell::Common::IObjectCollection;
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{
        DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW, ShellLink,
    };

    let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径: {e}"))?;
    let exe_text = exe.to_string_lossy().to_string();

    let handle = std::thread::spawn(move || -> Result<(), String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let list: ICustomDestinationList =
                CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("创建任务栏跳转列表失败: {e}"))?;
            list.SetAppID(&HSTRING::from(APP_ID))
                .map_err(|e| format!("设置 AppID 失败: {e}"))?;
            let mut slot: u32 = 0;
            let _removed: windows::Win32::UI::Shell::Common::IObjectArray = list
                .BeginList(&mut slot)
                .map_err(|e| format!("开始更新跳转列表失败: {e}"))?;

            if !dirs.is_empty() {
                let collection: IObjectCollection =
                    CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)
                        .map_err(|e| format!("创建跳转列表项集合失败: {e}"))?;
                let exe_h = HSTRING::from(exe_text.as_str());
                for dir in &dirs {
                    let link: IShellLinkW =
                        CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
                            .map_err(|e| format!("创建快捷方式失败: {e}"))?;
                    link.SetPath(&exe_h).map_err(|e| format!("设置快捷方式路径失败: {e}"))?;
                    let args = format!("\"{}\"", dir.to_string_lossy());
                    link.SetArguments(&HSTRING::from(args.as_str()))
                        .map_err(|e| format!("设置快捷方式参数失败: {e}"))?;
                    if let Some(name) = dir.file_name() {
                        let title = name.to_string_lossy().to_string();
                        link.SetDescription(&HSTRING::from(title.as_str())).ok();
                        if let Ok(store) = link.cast::<IPropertyStore>() {
                            let value = PROPVARIANT::from(title.as_str());
                            let _ = store.SetValue(&PKEY_Title, &value);
                        }
                    }
                    collection
                        .AddObject(&link)
                        .map_err(|e| format!("添加跳转列表项失败: {e}"))?;
                }
                list.AppendCategory(&HSTRING::from("常用项目"), &collection)
                    .map_err(|e| format!("写入常用项目分组失败: {e}"))?;
            }

            list.CommitList().map_err(|e| format!("提交跳转列表失败: {e}"))?;
            Ok(())
        }
    });
    handle.join().map_err(|_| "同步跳转列表线程异常".to_string())?
}

#[cfg(not(windows))]
fn sync_impl(_dirs: Vec<PathBuf>) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::collect_projects;

    #[test]
    fn filters_missing_and_duplicate_dirs() {
        let dir = std::env::temp_dir().join(format!("balsa-jumplist-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let missing = dir.join("missing");
        let input = vec![
            dir.to_string_lossy().to_string(),
            dir.to_string_lossy().to_string(),
            missing.to_string_lossy().to_string(),
            "  ".to_string(),
        ];
        let out = collect_projects(input);
        assert_eq!(out.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
