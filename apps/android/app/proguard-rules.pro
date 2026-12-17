# BoxModel.toString redacts heard, reply, partial and lastNotice by field name (privacy): keep the names under R8.
-keepclassmembernames class fun.openbob.box.BoxModel { *; }
