Feature: A developer reads and writes mail with the library

  @criterion-16
  Scenario: A template is written as rendered
    Given the OtpEmail template
    When the developer renders it with renderTemplate and writes it with compose
    Then each reader reads the HTML and the text as the plugin rendered them
