---
name: config-secret-check
description: 扫描 Maven 项目部署模块（含传递依赖）的依赖，判断配置中心 SDK（com.oppo.basic.heracles:heracles-client 或 io.esastack:conf-client-sdk-spring）版本是否支持配置中心界面加密功能，必要时升级 SDK 版本，并检查、补齐或清理 KMS 相关依赖（bcprov-jdk15on 1.62 / bctsp-jdk15 1.46、okhttp、jackson、kotlin-stdlib）。当用户询问配置中心明文转密文、界面加密功能是否可用、KMS 依赖检查/补齐、heracles-client 或 conf-client-sdk-spring 版本兼容性时使用；也用于 $conf.secret{} 密文口令放在 ShardingSphere/shardingjdbc 等框架自读的配置文件里、依赖与 SDK 都正确但仍认证失败（如 MySQL 1045、无解密异常栈）的情况。
version: 1.1.0
tags:
  - config-center
  - kms
  - maven
  - encryption
  - sdk-upgrade
  - shardingsphere
  - conf-secret
agentTypes: universal
---

# 配置中心加密能力与 KMS 依赖检查（config-secret-check）

目标：基于 Maven 项目的**部署模块**扫描依赖，确认 SDK 版本是否支持配置中心界面加密，按规则升级版本，并检查/补齐/清理 KMS 相关依赖，最后给出明确报告。

## 一、核心规则（严格按此判定）

### 1. SDK 版本判定（界面加密能力）

| SDK 坐标 | 可直接使用界面加密的版本 | 需要升级的版本 | 升级目标版本 |
|---|---|---|---|
| `com.oppo.basic.heracles:heracles-client` | `2.3.0 ~ 2.3.14` | 低于 `2.3.0`，或例外版本 `2.3.15`、`2.3.16` | `2.3.17` |
| `io.esastack:conf-client-sdk-spring` | `3.1.0 ~ 3.1.28` | 低于 `3.1.0`，或例外版本 `3.1.29`、`3.1.30` | `3.1.31` |

补充：
- 版本 `>= 2.3.17` / `>= 3.1.31` 视为已包含修复，可直接使用界面加密。
- 版本号按数字段比较（例如 `2.3.9 < 2.3.14`），禁止按字符串比较。
- 升级后必须明确告知用户：已将某依赖从旧版本升级至目标版本。
- **完成后必须提示用户：`2.3.17` 和 `3.1.31` 不能在欧洲区域发版。**

### 2. KMS 依赖判定（按 SDK 最终版本，升级后的版本以升级后为准）

| SDK 最终版本 | 链路 | 必须存在 | 必须移除 |
|---|---|---|---|
| `heracles-client` `2.3.5 ~ 2.3.16`（含升级后的 `2.3.17+`），或 `conf-client-sdk-spring` `> 3.1.8`（即 `3.1.9+`，含升级后的 `3.1.31`） | 新链路 | `org.bouncycastle:bcprov-jdk15on:1.62` | `org.bouncycastle:bctsp-jdk15:1.46` |
| `heracles-client` `2.3.0 ~ 2.3.4`，或 `conf-client-sdk-spring` `3.x ~ 3.1.8` | 旧链路 | `bctsp-jdk15:1.46`、`okhttp:4.9.0`、`jackson-databind:2.10.1`、`jackson-annotations:2.10.1`、`kotlin-stdlib:1.3.70` | 无 |

边界口径：`2.3.5` 归入新链路；旧链路仅 `2.3.0 ~ 2.3.4`。

**重要（安全风险，必须严格遵守）**：早期安全团队使用 `bctsp-jdk15:1.46`，现已切换为 `bcprov-jdk15on:1.62`，两者不兼容，同时引入存在循环依赖风险。新链路下引入/保留 `bcprov-jdk15on` 时**必须删除 `bctsp-jdk15`**，两者不可共存；不同时引入则无此风险，检查时要重点关注。

### 3. 依赖片段（照抄，不要改版本号）

新链路 - 需新增（若缺失）：
```xml
<dependency>
    <groupId>org.bouncycastle</groupId>
    <artifactId>bcprov-jdk15on</artifactId>
    <version>1.62</version>
</dependency>
```

新链路 - 必须删除（若存在）：
```xml
<dependency>
    <groupId>org.bouncycastle</groupId>
    <artifactId>bctsp-jdk15</artifactId>
    <version>1.46</version>
</dependency>
```

旧链路 - 缺失时补齐（已存在则跳过）：
```xml
<dependency>
    <groupId>org.bouncycastle</groupId>
    <artifactId>bctsp-jdk15</artifactId>
    <version>1.46</version>
</dependency>

<dependency>
    <groupId>com.squareup.okhttp3</groupId>
    <artifactId>okhttp</artifactId>
    <version>4.9.0</version>
</dependency>

<dependency>
    <groupId>com.fasterxml.jackson.core</groupId>
    <artifactId>jackson-databind</artifactId>
    <version>2.10.1</version>
</dependency>

<dependency>
    <groupId>com.fasterxml.jackson.core</groupId>
    <artifactId>jackson-annotations</artifactId>
    <version>2.10.1</version>
</dependency>

<dependency>
    <groupId>org.jetbrains.kotlin</groupId>
    <artifactId>kotlin-stdlib</artifactId>
    <version>1.3.70</version>
</dependency>
```

## 二、执行流程

### Step 1：确定部署模块

- 找到被实际打包/部署的模块：含启动类（`@SpringBootApplication` / `public static void main`）、`spring-boot-maven-plugin`、`war` 打包、`assembly`、Dockerfile/启动脚本引用的模块。
- 单模块项目：根模块即部署模块。
- 多候选或无法判断时，向用户确认部署模块，不要猜测。
- 若部署模块非根模块，同时读取其父 pom 的 `dependencyManagement` 与 `properties`（版本常通过 `${...}` 继承）。

### Step 2：扫描部署模块的 Maven 依赖

优先执行 Maven 命令（包含传递依赖）：

```bash
mvn -q -pl <deploy-module> -am dependency:tree -Dincludes=io.esastack:conf-client-sdk-spring,com.oppo.basic.heracles:heracles-client,org.bouncycastle:bcprov-jdk15on,org.bouncycastle:bctsp-jdk15,com.squareup.okhttp3:okhttp,com.fasterxml.jackson.core:jackson-databind,com.fasterxml.jackson.core:jackson-annotations,org.jetbrains.kotlin:kotlin-stdlib
```

- 记录每个依赖的坐标、版本、直接/传递来源。
- `mvn` 不可用、离线或网络失败时：退化为解析部署模块 pom 及其父 pom、`dependencyManagement`、`properties`（解析 `${...}` 占位符），并在报告中注明“未解析传递依赖，建议本地执行 `mvn dependency:tree` 复核”。
- 若项目中既无 `heracles-client` 也无 `conf-client-sdk-spring`：告知用户未发现配置中心 SDK，停止升级与 KMS 处理（可请用户确认是否使用其他坐标）。
- 若两种 SDK 同时存在：分别判定，并在报告中提示冲突风险。

### Step 3：SDK 版本判定与升级

1. 版本在“可直接使用”区间或已 `>=` 升级目标版本：提示用户“当前版本可直接使用配置中心界面加密能力”，无需升级。
2. 版本低于下限或属于例外版本（`2.3.15`、`2.3.16` / `3.1.29`、`3.1.30`）：将版本修改为目标版本（`2.3.17` / `3.1.31`）。
   - 修改实际声明版本的位置：部署模块 pom、父 pom 的 `dependencyManagement` 或 `properties`，确保只在一处生效、不留重复冲突声明。
   - 不破坏原有 `exclusions`、`scope` 等配置。
   - 修改后输出：“已将 `坐标` 从 `旧版本` 升级至 `目标版本`”。
3. 版本恰好为 `2.3.0 ~ 2.3.14` 或 `3.1.0 ~ 3.1.28`：无需升级。

### Step 4：KMS 依赖检查与处理（按升级后的最终版本判定链路）

**新链路**（`heracles-client 2.3.5+` 或 `conf-client-sdk-spring > 3.1.8`）：
- 检查是否已有 `org.bouncycastle:bcprov-jdk15on`：
  - 不存在 → 在部署模块 pom 的 `<dependencies>` 中新增（版本 `1.62`；若项目由其父 pom 的 `dependencyManagement` 管理版本，遵循项目写法但保证版本为 `1.62`）。
  - 已存在 → 说明“kms 依赖已存在”，不重复添加。
- 检查是否存在 `org.bouncycastle:bctsp-jdk15`（含直接依赖声明）：
  - 存在 → **删除该依赖声明**，并提示原因（与 `bcprov-jdk15on` 不兼容，同时引入有循环依赖风险）。
  - 不存在 → 无需处理。
- 若 `bctsp-jdk15` 是通过其它依赖传递引入的，提示用户在对应依赖上添加 `exclusion`，确保最终不共存。

**旧链路**（`heracles-client 2.3.0 ~ 2.3.4` 或 `conf-client-sdk-spring 3.x ~ 3.1.8`）：
- 逐项检查 5 个依赖（`bctsp-jdk15:1.46`、`okhttp:4.9.0`、`jackson-databind:2.10.1`、`jackson-annotations:2.10.1`、`kotlin-stdlib:1.3.70`）：
  - 已存在 → 跳过；
  - 不存在 → 补齐对应 `<dependency>` 块。
- 若项目中同时存在 `bcprov-jdk15on` 与 `bctsp-jdk15`，提示不可共存风险（需要人工确认保留哪一个）。

### Step 5：输出检查报告

使用以下模板输出：

```markdown
# 配置中心加密能力检查报告

- 部署模块：<模块名/路径>
- 扫描方式：mvn dependency:tree / pom 解析（未含传递依赖时注明）
- 配置中心 SDK：<坐标> 当前版本 <版本>（来源：直接依赖/传递依赖）
- 版本判定：可直接使用界面加密能力 / 已升级：<旧版本> -> <目标版本>
- KMS 依赖链路：新链路（bcprov-jdk15on）/ 旧链路（bctsp-jdk15 + okhttp + jackson + kotlin）
- 依赖处理结果：
  - 新增：<坐标:版本 列表，或“无”>
  - 删除：<坐标:版本 列表，或“无”>
  - 已存在，跳过：<坐标:版本 列表，或“无”>
- 重要提示：
  - <版本升级说明>
  - 2.3.17 和 3.1.31 不能在欧洲区域发版
  - bctsp-jdk15 与 bcprov-jdk15on 不可共存，存在循环依赖风险
  - 建议执行 mvn dependency:tree 复核修改结果并重新构建
```

## 三、边界与注意事项

- 只做本 skill 规定的修改（SDK 版本升级、KMS 依赖增删），不改动无关依赖、版本或文件格式。
- 若依赖版本由父 pom/property 统一管理，优先改管理处而不是在子模块硬编码版本。
- 无法识别的版本、无法定位部署模块、无法定位版本声明处时，向用户确认，不擅自猜测。
- 例外版本 `2.3.15`、`2.3.16`、`3.1.29`、`3.1.30` 必须升级，不能当作可用版本。
- 口令以 `$conf.secret{}` 存放在框架自读的配置文件（如 ShardingSphere 的 `shardingjdbc.yaml`）时，先看第五节：只有 KV 路径会解密，文件下发路径不解密。
- 完成后必须明确提示：哪些版本已升级（旧 -> 新）、哪些依赖已添加/删除/已存在、最终是否可直接使用配置中心界面加密功能，以及 **`2.3.17` 和 `3.1.31` 不能在欧洲区域发版**。

## 四、示例

**示例 1**：单模块 Spring Boot 项目，`conf-client-sdk-spring` 为 `3.1.29`，已声明 `bctsp-jdk15:1.46`。
- 判定 `3.1.29` 为例外版本 → 升级至 `3.1.31`，提示已升级。
- 最终版本 `3.1.31 > 3.1.8` → 新链路：新增 `bcprov-jdk15on:1.62`，删除 `bctsp-jdk15:1.46`。
- 报告结论：升级完成，依赖已切换，可直接使用界面加密能力。

**示例 2**：`heracles-client` 为 `2.3.3`，已有 `bctsp-jdk15:1.46`，缺少 `okhttp`、`kotlin-stdlib`。
- 判定 `2.3.3` 可直接使用界面加密能力，无需升级。
- 旧链路 → 跳过 `bctsp-jdk15`，补齐 `okhttp:4.9.0`、`kotlin-stdlib:1.3.70`（以及缺失的 jackson 依赖）。
- 报告结论：kms 依赖已补齐，可直接使用界面加密能力。

**示例 3**：`heracles-client` 为 `2.3.15`（或 `2.3.16`），只声明了 `bctsp-jdk15:1.46`。
- 判定 `2.3.15`（或 `2.3.16`）为例外版本 → 升级至 `2.3.17`。
- 最终版本 `2.3.17 >= 2.3.5` → 新链路：新增 `bcprov-jdk15on:1.62`，删除 `bctsp-jdk15:1.46`。

## 五、文件型配置接入（框架自读配置文件，如 ShardingSphere）

本节处理「依赖与 SDK 版本都判定正确，但框架仍然拿到密文」的情况。

### 1. 触发症状

- 认证失败（如 MySQL `errorCode 1045`、`Access denied ... (using password: YES)`），**没有任何解密异常栈**，连接池反复重试。
- 密文口令写在 classpath 的配置文件里（`shardingjdbc.yaml`、`*.properties` 等），由框架自己读文件。

### 2. 机制：只有 KV 路径会解密

| 路径 | 入口 | 是否解密 | 落点 |
| --- | --- | --- | --- |
| 文件下发 | `ConfigLoader.loadConfigForDownLoad(config, tmpDir, downloadDir)` | 否 | 下载目录与 classpath |
| KV | `ConfigLoader.loadConfig(config)` | 是 | `StorageCenter` / `KVStore` |

- 文件下发路径的入参来自远端下载接口，原文直接落盘，中间不调用解密。
- KV 路径先 `StorageCenter.putIfChanged(config)`，再由 `KMSProcess` 就地改写 value，所以 `StorageCenter` 里存的是**已解密**内容。
- 框架用 `jdbc:shardingsphere:classpath:xxx.yaml` 这类 URL 自读文件时，不经过 Spring 的 DataSource 属性绑定，也不经过 SDK 的 KV 体系，读到的就是磁盘原文。

结论：只要密文写在框架自读的配置文件里，KMS 参数与 SDK 版本都解决不了；必须由应用把已解密内容交给框架。

### 3. 做法

1. 从 SDK 已解密存储取整份配置（heracles：`StorageCenter.getInstance().get(配置文件名).getValue()`）。
2. 校验内容里不再出现 `$conf.secret{`，出现就抛异常让启动失败，不要静默使用密文。
3. 用框架的内存入口构造，不落盘明文文件。ShardingSphere 5.3.2 示例：

```java
@Bean
public DataSource dataSource() throws SQLException, IOException {
    Config config = StorageCenter.getInstance().get("shardingjdbc.yaml");
    String yaml = requireDecrypted("shardingjdbc.yaml", config == null ? null : config.getValue());
    YamlRootConfiguration rootConfig = (YamlRootConfiguration) YamlEngine.unmarshal(
            yaml.getBytes(StandardCharsets.UTF_8), YamlRootConfiguration.class);
    return YamlShardingSphereDataSourceFactory.createDataSourceWithoutCache(rootConfig);
}
```

`requireDecrypted` 负责空值与残留密文校验。容器里已有 `DataSource` Bean 时，Spring Boot 的 `DataSourceAutoConfiguration` 会让位；yaml 里的规则与算法原样复用，不需要手工转换。

### 4. 不要这样做

| 做法 | 原因 |
| --- | --- |
| 生成临时明文文件再让框架读 | 明文落盘 |
| 靠 Spring 属性注入或连接池配置 | 框架自己按文件建池，属性绑定与 SDK 存储无关 |
| 指望配好 KMS 参数或换 SDK 版本 | 只影响 KV 路径 |
| 自己实现解密 | 解密必须由 SDK 完成，避免与平台格式漂移 |
| 先断言「解不了」再要求重新加密 | 否定断言必须真调验证；seckit 是把整串交给 KMS 服务解，客户端没有解析代码不代表解不了 |

### 5. 依赖与配置要点

- `heracles-client` 把 okhttp 声明为 `provided`，解密路径运行期需要它；`SecKitCredentialSecurity`（`com.oppo.osec.seckit:creadentialsecurity`）SDK 未声明，需要应用自带；`Base64` 由 BC 提供。
- KMS 参数（如 `heracles_kms_url`、`heracles_kms_env`）一般只能走部署侧：环境变量、JVM `-D` 或包内 `heracles.properties`；配置中心的应用设置接口通常不返回这两项，需实测确认。
- SDK 版本与 KMS 依赖仍按第一节、第二节判定；本节只解决「框架怎么拿到明文」。

### 6. 验证

- 成功关键字：`====== Secret info : {} decrypt success ======`、`====== Config:{} KMS decrypt success ======`，且不再有认证失败。
- 排错顺序：先确认有没有 `decrypt success`，再区分「没解密」与「解密了但连不上」。
- 配置只在启动时读取一次；SDK 运行期更新配置不会重建连接池，需要重启。
