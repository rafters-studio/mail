Feature: A developer writes a React Email template

  @criterion-16
  Scenario: A template is written as rendered
    Given the OtpEmail template
    When the developer renders it with renderTemplate and writes it with compose
    Then each reader reads the HTML and the text as the plugin rendered them
