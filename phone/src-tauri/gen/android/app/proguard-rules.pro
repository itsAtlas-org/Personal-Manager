# Called from Rust by name (src/android.rs).
-keep class org.itsatlas.pm.Native { *; }
-keep class org.itsatlas.pm.WatchService { void onEvent(java.lang.String); }
-keep class org.itsatlas.pm.PhonePlugin { *; }
-keep class org.itsatlas.pm.*Args { *; }
