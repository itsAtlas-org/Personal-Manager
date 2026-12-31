# Called from Rust by name (src/android.rs).
-keep class org.itsatlas.pm.trial.Native { *; }
-keep class org.itsatlas.pm.trial.WatchService { void onEvent(java.lang.String, java.lang.String, java.lang.String, long); }
-keep class org.itsatlas.pm.trial.PhonePlugin { *; }
-keep class org.itsatlas.pm.trial.*Args { *; }
